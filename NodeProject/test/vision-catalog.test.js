import assert from 'node:assert/strict';
import test from 'node:test';
import axios from 'axios';

// The catalog creates its own Axios instance. Keep these tests offline and
// exercise the same search, featured and direct lookup entry points as Pastel.
let respond;
const adapter = axios.defaults.adapter;
axios.defaults.adapter = async config => ({status: 200, data: await respond(config)});
const {featuredApps, lookupApp, searchApps} = await import('../src/catalog.js');
axios.defaults.adapter = adapter;

const vision = {platform: 'vision', country: 'us'};
const catalog = 'https://apps.apple.com/api/apps/v1/catalog/us/apps';
function nativeApp(id, name = 'Native App') {
    return {
        id, type: 'apps', href: `/v1/catalog/us/apps/${id}?l=zh-Hans-CN`,
        attributes: {
            name, deviceFamilies: ['iphone', 'realityDevice', 'ipad'],
            platformAttributes: {
                ios: {externalVersionId: 111, bundleId: 'ios.app'},
                xros: {
                    externalVersionId: 222, bundleId: 'vision.app',
                    versionHistory: [
                        {externalVersionId: 221, versionDisplay: '1.0'},
                        {externalVersionId: '222', versionDisplay: '2.0', releaseDate: '2026-12-20'},
                    ],
                    offers: [{priceFormatted: '$0.00', assets: [{size: 1234}]}],
                    artwork: {url: 'https://example.invalid/AppIcon.lsr/{w}x{h}{c}.{f}'},
                },
            },
        },
    };
}

function page(intent, ids) {
    const items = ids.map(id => ({purchaseConfiguration: {
        metricsPlatformDisplayStyle: 'vision', appPlatforms: ['vision'],
        buyParams: `salableAdamId=${id}&appExtVrsId=222`,
    }}));
    const data = {shelves: [{items}], canonicalURL: 'https://apps.apple.com/us/vision/apps-and-games'};
    return `<script id="serialized-server-data">${JSON.stringify({data: [{intent, data}]})}</script>`;
}

test('Vision rejects iPhone-only apps, invalid versions and a different storefront even with no matches', async () => {
    const app = nativeApp('444934666', 'Vision Reality');
    respond = ({url}) => {
        assert.equal(url, catalog);
        return {data: [app]};
    };
    const lookup = () => searchApps('https://apps.apple.com/us/app/qq/id444934666', vision);
    app.href = '/v1/catalog/cn/apps/444934666';
    assert.equal((await lookup()).count, 0);
    app.href = '/v1/catalog/us/apps/444934666';
    app.attributes.deviceFamilies = ['iphone', 'ipad'];
    assert.equal((await lookup()).count, 0);
    app.attributes.deviceFamilies.push('realityDevice');
    app.attributes.platformAttributes.xros.externalVersionId = 0;
    assert.equal((await lookup()).count, 0);
    delete app.attributes.platformAttributes.xros;
    assert.equal((await lookup()).count, 0);
});

test('a universal app uses visionOS metadata and the matching version, independent of response order', async () => {
    respond = ({url, params, maxRedirects}) => {
        assert.equal(url, catalog);
        assert.equal(maxRedirects, 0);
        assert.equal(params.platform, 'realityDevice');
        assert.equal(params.extend, 'versionHistory');
        assert.equal(params.ids, '10001');
        return {data: [nativeApp('99999'), nativeApp('10001')]};
    };
    const {results} = await lookupApp('10001', vision);
    assert.equal(results.length, 1);
    const [app] = results;
    assert.equal(app.platform, 'vision');
    assert.equal(app.bundleId, 'vision.app');
    assert.equal(app.version, '2.0');
    assert.equal(app.currentVersionReleaseDate, '2026-12-20');
    assert.equal(app.fileSizeBytes, '1234');
    assert.equal(app.trackViewUrl, 'https://apps.apple.com/us/app/id10001?platform=vision');
    assert.match(app.artworkUrl, /128x128bb.jpg$/);
});

test('a regional iPhone landing page cannot replace a US Vision keyword search', async () => {
    respond = ({url, params}) => {
        if (url.endsWith('/us/vision/search')) return page({storefront: 'cn', platform: 'iphone'}, ['444934666']);
        if (url.includes('explore.appleservices.apple')) return '';
        if (url.endsWith('/search')) {
            assert.equal(params.term, 'Disney');
            assert.equal(params.country, 'us');
            return {results: [{trackId: 1446075923}, {trackId: 414478124}]};
        }
        assert.equal(url, catalog);
        assert.equal(params.ids, '1446075923,414478124');
        return {data: [nativeApp('1446075923', 'Disney+'), {id: '414478124', type: 'apps', attributes: {}}]};
    };
    assert.deepEqual((await searchApps('Disney', vision)).results.map(app => app.name), ['Disney+']);
});

test('a valid empty Vision search stays empty without general search results', async () => {
    let requests = 0;
    respond = () => {
        requests++;
        return page({storefront: 'us', platform: 'vision', term: 'nothing'}, []);
    };
    assert.equal((await searchApps('nothing', vision)).count, 0);
    assert.equal(requests, 1);
});

test('featured pages paginate after removing duplicates and apps without native builds', async () => {
    respond = ({url, params}) => {
        if (url.endsWith('/us/vision/apps-and-games')) return page({storefront: 'us'}, ['10001', '10002', '10002', '10003']);
        assert.equal(url, catalog);
        assert.equal(params.ids, '10001,10002,10003');
        return {data: [nativeApp('10003'), nativeApp('10002')]};
    };
    const result = await featuredApps({...vision, limit: 1, offset: 1});
    assert.equal(result.count, 2);
    assert.equal(result.hasMore, false);
    assert.deepEqual(result.results.map(a => a.id), ['10003']);
});

test('redirect fallback takes only verified app links from the Apple Vision Pro guide', async () => {
    respond = ({url, params}) => {
        if (url.endsWith('/us/vision/apps-and-games')) throw new Error('302');
        if (url.endsWith('/apple-vision-pro')) return '<script src="/mdsa/sample/props/en-US/apps.js?x=1&amp;y=2"></script>';
        if (url.endsWith('/apps.js?x=1&y=2')) return [
            'https://apps.apple.com/us/app/spatial/id10001',
            'https://tv.apple.com/us/movie/example/id10002',
            'https://apps.apple.com/us/app/phone/id10003',
        ].join('\n');
        assert.equal(url, catalog);
        assert.equal(params.ids, '10001,10003');
        return {data: [nativeApp('10001')]};
    };
    assert.deepEqual((await featuredApps(vision)).results.map(a => a.id), ['10001']);
});

test('words in an app URL do not change the selected iPhone or iPad platform', async () => {
    respond = () => ({results: [{trackId: 10001, trackViewUrl: 'https://apps.apple.com/us/app/vision-reality/id10001'}]});
    for (const platform of ['iphone', 'ipad']) {
        const {results} = await lookupApp('10001', {country: 'us', platform});
        assert.equal(results[0].platform, platform);
    }
});
