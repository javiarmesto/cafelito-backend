import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createReleases } from '../src/services/releases.js'

const id = '00112233-4455-6677-8899-aabbccddeeff'
const other = '11223344-5566-7788-99aa-bbccddeeff00'
const env = { BC_TENANT_ID: id, BC_COMPANY_ID: other, BC_ENVIRONMENT: 'Sandbox',
  BC_CLIENT_ID: 'test', BC_CLIENT_SECRET: 'test', BC_BAG_250G_UOM: 'BAG250' }
const coffee = { id, number: 'TEST-COFFEE', displayName: 'Café de ensayo', displayName2: 'Tueste medio',
  itemCategoryCode: 'CAFELITO', type: 'Inventory', blocked: false, unitPrice: 18.5,
  priceIncludesTax: false, inventory: 0, baseUnitOfMeasureCode: 'BAG250' }

function setup(handle, now) {
  return createReleases(env, async (input, options) => {
    const url = new URL(input)
    if (url.hostname === 'login.microsoftonline.com') return Response.json({ access_token: 'test', expires_in: 3600 })
    assert.equal(options.headers.Authorization, 'Bearer test')
    return handle(url)
  }, now)
}

test('publishes the approved bag and exact USD price with zero stock; filters private, blocked and wrong-unit items', async () => {
  let calls = 0
  const service = setup(url => {
    calls++
    assert.match(url.searchParams.get('$filter'), /CAFELITO/)
    return Response.json({ value: [coffee, { ...coffee, blocked: true }, { ...coffee, itemCategoryCode: 'PRIVATE' },
      { ...coffee, baseUnitOfMeasureCode: 'KG' }, { ...coffee, unitPrice: 0 }] })
  })
  const [a, b] = await Promise.all([service.list(), service.list()])
  assert.equal(calls, 1)
  assert.deepEqual(a, b)
  assert.deepEqual(a.items, [{ id, number: coffee.number, name: coffee.displayName, description: coffee.displayName2,
    price: 18.5, currency: 'USD', unit: 'bolsa de 250 g', includesTax: false, stock: 0,
    picture: '/api/catalog/releases/' + id + '/picture' }])
  assert.equal(await service.picture(other), null)
  assert.equal(calls, 1)
})

test('follows a same-company next page and reads its picture', async () => {
  const bytes = new Uint8Array([255,216,255,217])
  const service = setup(url => {
    if (url.pathname.endsWith('/content')) return new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } })
    if (url.pathname.endsWith('/picture')) return Response.json({ 'pictureContent@odata.mediaReadLink': url.href + '(' + id + ')/content' })
    if (url.searchParams.has('next')) return Response.json({ value: [coffee] })
    return Response.json({ value: [], '@odata.nextLink': url.pathname + '?next=2' })
  })
  const image = await service.picture(id)
  assert.equal(image.type, 'image/jpeg')
  assert.deepEqual(image.bytes, Buffer.from(bytes))
})

test('rejects a continuation pointing outside the configured company', async () => {
  const service = setup(() => Response.json({ value: [], '@odata.nextLink': 'https://example.org/items' }))
  await assert.rejects(service.list(), /continuation/)
})

test('an unavailable ERP can recover on the next refresh', async () => {
  let fails = true
  const service = setup(() => fails ? new Response(null, { status: 503 }) : Response.json({ value: [] }))
  await assert.rejects(service.list(), /unavailable/)
  fails = false
  assert.deepEqual((await service.list()).items, [])
})

test('a missing picture leaves the item visible', async () => {
  const service = setup(url => url.pathname.endsWith('/picture') ? new Response(null, { status: 404 }) : Response.json({ value: [coffee] }))
  assert.equal(await service.picture(id), null)
  assert.equal((await service.list()).items.length, 1)
})

function pictureFixture(rows = [coffee], size = 4) {
  const state = { now: 0, rows, metadataCalls: 0, downloads: 0, metadataStatus: 200,
    downloadStatus: 200, catalogStatus: 200, waitForDownload: null }
  const service = setup(async url => {
    if (url.pathname.endsWith('/content')) {
      state.downloads++
      await state.waitForDownload?.()
      return new Response(new Uint8Array(size), { status: state.downloadStatus,
        headers: { 'Content-Type': 'image/jpeg' } })
    }
    if (url.pathname.endsWith('/picture')) {
      state.metadataCalls++
      if (state.metadataStatus !== 200) return new Response(null, { status: state.metadataStatus })
      return Response.json({ 'pictureContent@odata.mediaReadLink': url.href + '(' + id + ')/content' })
    }
    if (state.catalogStatus !== 200) return new Response(null, { status: state.catalogStatus })
    return Response.json({ value: state.rows })
  }, () => state.now)
  return { service, state }
}

test('deduplicates concurrent cold requests and reuses a completed picture until its fixed TTL', async () => {
  const { service, state } = pictureFixture()
  const images = await Promise.all(Array.from({ length: 10 }, () => service.picture(id)))
  assert.ok(images.every(image => image.type === 'image/jpeg' && image.bytes.length === 4))
  assert.equal(state.metadataCalls, 1)
  assert.equal(state.downloads, 1)
  state.now = 59999
  assert.deepEqual(await service.picture(id), images[0])
  assert.equal(state.downloads, 1)
  state.now = 60000
  await Promise.all([service.picture(id), service.picture(id)])
  assert.equal(state.metadataCalls, 2)
  assert.equal(state.downloads, 2)
})

test('checks current publication before cached images and fails closed on catalog errors', async () => {
  const { service, state } = pictureFixture()
  await service.picture(id)
  state.now = 10000
  state.catalogStatus = 503
  await assert.rejects(service.picture(id), /items unavailable/)
  state.catalogStatus = 200
  state.rows = [{ ...coffee, blocked: true }]
  assert.equal(await service.picture(id), null)
  assert.equal(state.downloads, 1)
  state.now = 20000
  state.rows = [coffee]
  await service.picture(id)
  assert.equal(state.downloads, 2)
})

test('does not publish a slow download if the item is withdrawn while it is in flight', async () => {
  const { service, state } = pictureFixture()
  let release, started
  const gate = new Promise(resolve => { release = resolve })
  const downloading = new Promise(resolve => { started = resolve })
  state.waitForDownload = () => { started(); return gate }
  const pending = service.picture(id)
  await downloading
  state.now = 10000
  state.rows = []
  release()
  assert.equal(await pending, null)
  state.now = 20000
  state.rows = [coffee]
  state.waitForDownload = null
  await service.picture(id)
  assert.equal(state.downloads, 2)
})

test('does not cache upstream failures or leave a rejected in-flight request behind', async () => {
  const { service, state } = pictureFixture()
  state.downloadStatus = 503
  const results = await Promise.allSettled([service.picture(id), service.picture(id)])
  assert.ok(results.every(result => result.status === 'rejected'))
  assert.equal(state.metadataCalls, 1)
  assert.equal(state.downloads, 1)
  state.downloadStatus = 200
  assert.equal((await service.picture(id)).type, 'image/jpeg')
  assert.equal(state.metadataCalls, 2)
  assert.equal(state.downloads, 2)
})

test('caches missing pictures briefly and retries them after expiry', async () => {
  const { service, state } = pictureFixture()
  state.metadataStatus = 404
  assert.equal(await service.picture(id), null)
  assert.equal(await service.picture(id), null)
  assert.equal(state.metadataCalls, 1)
  state.metadataStatus = 200
  state.now = 60000
  assert.equal((await service.picture(id)).type, 'image/jpeg')
  assert.equal(state.metadataCalls, 2)
})

function assortment(count) {
  return Array.from({ length: count }, (_, i) => ({ ...coffee,
    id: i.toString(16).padStart(8, '0') + '-4455-6677-8899-aabbccddeeff' }))
}

test('evicts the least recently used entry when the 32-picture limit is reached', async () => {
  const rows = assortment(33)
  const { service, state } = pictureFixture(rows)
  for (const row of rows.slice(0, 32)) await service.picture(row.id)
  await service.picture(rows[0].id)
  await service.picture(rows[32].id)
  await service.picture(rows[0].id)
  assert.equal(state.downloads, 33)
  await service.picture(rows[1].id)
  assert.equal(state.downloads, 34)
})

test('evicts by total bytes even before the entry limit is reached', async () => {
  const rows = assortment(7)
  const { service, state } = pictureFixture(rows, 5 * 1024 * 1024)
  for (const row of rows) await service.picture(row.id)
  await service.picture(rows[6].id)
  assert.equal(state.downloads, 7)
  await service.picture(rows[0].id)
  assert.equal(state.downloads, 8)
})
