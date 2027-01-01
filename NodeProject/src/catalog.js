import axios from 'axios';
import {t} from './i18n.js';

const catalogClient = axios.create({
    timeout: 20000,
    headers: {
        'User-Agent': 'IPA Download/1.0',
        'Accept': 'application/json',
    },
    validateStatus: (status) => status >= 200 && status < 300,
});

// Storefront and display language are independent (e.g. Chinese names in US).
export function catalogLocale(language = process.env.IPA_LANG || 'en') {
    const code = language.toLowerCase().replaceAll('_', '-');
    if (code.startsWith('zh')) return /hant|tw|hk/.test(code) ? 'zh_tw' : 'zh_cn';
    return {ja: 'ja_jp', ko: 'ko_kr', th: 'th_th'}[code.split('-')[0]] || 'en_us';
}
catalogClient.interceptors.request.use(config => {
    config.headers['Accept-Language'] = catalogLocale().replace('_', '-');
    if (new URL(config.url).hostname === 'itunes.apple.com') {
        config.params = {...config.params, lang: catalogLocale()};
    }
    return config;
});

function asText(value) {
    if (value === undefined || value === null) return '';
    return String(value).trim();
}

function firstLine(value) {
    return asText(value).replace(/\r/g, '\n').split('\n')[0].trim();
}

function extractAppId(input) {
    const value = asText(input);
    if (!value) return '';

    const idMatch = value.match(/(?:^|[^a-zA-Z])id(\d{5,})(?:\D|$)/);
    if (idMatch) return idMatch[1];

    const plainMatch = value.match(/^\d{5,}$/);
    if (plainMatch) return value;

    return '';
}

function normalizeSearchPlatform(value) {
    const platform = asText(value).toLowerCase().replace(/[\s_-]+/g, '');
    if (platform === 'ipad' || platform === 'ipados' || platform === 'tablet') return 'ipad';
    if (platform === 'vision' || platform === 'visionpro' || platform === 'visionos' || platform === 'applevisionpro') return 'vision';
    return 'iphone';
}

function searchEntityForPlatform(platform) {
    return platform === 'ipad' ? 'iPadSoftware' : 'software';
}

function appPlatformFromItem(item, fallback = '') {
    const supportedDevices = Array.isArray(item?.supportedDevices) ? item.supportedDevices : [];
    if (supportedDevices.some(device => /^(?:AppleVisionPro|RealityDevice)/i.test(device))) return 'vision';
    return normalizeSearchPlatform(fallback);
}

function normalizeApp(item, source = 'apple', platform = '') {
    return {
        id: asText(item.trackId),
        name: asText(item.trackName || item.trackCensoredName),
        artistName: asText(item.artistName || item.sellerName),
        bundleId: asText(item.bundleId),
        version: asText(item.version),
        minimumOsVersion: asText(item.minimumOsVersion),
        price: asText(item.formattedPrice || item.price),
        fileSizeBytes: asText(item.fileSizeBytes),
        artworkUrl: asText(item.artworkUrl100 || item.artworkUrl60 || item.artworkUrl512),
        trackViewUrl: asText(item.trackViewUrl),
        currentVersionReleaseDate: asText(item.currentVersionReleaseDate || item.releaseDate),
        source,
        platform: appPlatformFromItem(item, platform),
    };
}

function normalizeRSSApp(item, source = 'apple-rss') {
    return {
        id: asText(item.id),
        name: asText(item.name),
        artistName: asText(item.artistName),
        bundleId: '',
        version: '',
        minimumOsVersion: '',
        price: '',
        fileSizeBytes: '',
        artworkUrl: asText(item.artworkUrl100),
        trackViewUrl: asText(item.url),
        currentVersionReleaseDate: asText(item.releaseDate),
        source,
        platform: normalizeSearchPlatform(source),
    };
}

function normalizeLegacyRSSApp(item, source = 'apple-rss') {
    const images = Array.isArray(item?.['im:image']) ? item['im:image'] : [];
    const largestImage = images[images.length - 1] || {};
    const id = asText(item?.id?.attributes?.['im:id']);
    const link = asText(item?.link?.attributes?.href || item?.id?.label);

    return {
        id,
        name: asText(item?.['im:name']?.label),
        artistName: asText(item?.['im:artist']?.label),
        bundleId: asText(item?.id?.attributes?.['im:bundleId']),
        version: '',
        minimumOsVersion: '',
        price: asText(item?.['im:price']?.label),
        fileSizeBytes: '',
        artworkUrl: asText(largestImage?.label),
        trackViewUrl: link,
        currentVersionReleaseDate: asText(item?.['im:releaseDate']?.label),
        source,
        platform: normalizeSearchPlatform(source),
    };
}

// Only take candidates from the requested Vision page. Apple sometimes redirects
// to a different storefront's iPhone Today page even for a Vision search.
function visionPageIDs(html, country, term) {
    const script = asText(html).match(/<script\b[^>]*\bid=["']serialized-server-data["'][^>]*>([\s\S]*?)<\/script>/i);
    if (!script) return null;
    const page = JSON.parse(script[1]).data?.find(({intent, data}) =>
        intent?.storefront === country && (term
            ? intent.platform === 'vision' && intent.term === term
            : data?.canonicalURL === `https://apps.apple.com/${country}/vision/apps-and-games`));
    if (!Array.isArray(page?.data?.shelves)) return null;

    const ids = new Set();
    function collect(value) {
        if (!value || typeof value !== 'object') return;
        const offer = value.purchaseConfiguration;
        if (offer?.metricsPlatformDisplayStyle === 'vision' && offer.appPlatforms?.includes('vision')) {
            const id = new URLSearchParams(offer.buyParams).get('salableAdamId');
            if (id && /^\d+$/.test(id)) ids.add(id);
        }
        for (const child of Object.values(value)) collect(child);
    }
    collect(page.data.shelves);
    return [...ids];
}

// The public Vision Pro guide also includes Vision-only apps absent from
// general charts. Read its App Store links as text, never execute the script.
async function visionGuideIDs() {
    const origin = 'https://explore.appleservices.apple';
    const options = {maxRedirects: 0, timeout: 3500, responseType: 'text'};
    const {data: html} = await catalogClient.get(`${origin}/apple-vision-pro`, options);
    const source = html.match(/<script\b[^>]*\bsrc=["'](\/mdsa\/[^"']+\/props\/[^"']+\.js[^"']*)["']/i)?.[1];
    if (!source) return [];
    const url = new URL(source.replaceAll('&amp;', '&'), origin);
    if (url.origin !== origin) return [];
    const {data} = await catalogClient.get(url.href, options);
    return Array.from(data.matchAll(/https:\/\/apps\.apple\.com\/[a-z]{2}\/app\/[^/"'?#\s]+\/id(\d+)/gi), m => m[1]);
}

async function discoverVisionApps(country, term = '') {
    const url = `https://apps.apple.com/${country}/vision/${term ? 'search' : 'apps-and-games'}`;
    let ids = null;
    try {
        const {data} = await catalogClient.get(url, {
            params: term ? {term} : undefined,
            headers: {'Accept': 'text/html,application/xhtml+xml'},
            maxRedirects: 0,
            timeout: 5000,
        });
        ids = visionPageIDs(data, country, term);
    } catch {
        // Keep the selected country when a redirect or markup change prevents discovery.
    }
    if (ids !== null) return lookupVisionApps(ids, country);

    const guide = visionGuideIDs().catch(() => []);
    if (!term) {
        const featured = await guide;
        if (featured.length) return lookupVisionApps(featured, country);
        const ranked = await fetchRankedRSSApps(country);
        return lookupVisionApps(ranked.map(app => app.id), country);
    }

    const [{data}, featured] = await Promise.all([
        catalogClient.get('https://itunes.apple.com/search', {
            params: {term, country, entity: 'software', limit: 100},
        }),
        guide,
    ]);
    const matches = new Set((data.results || []).map(item => asText(item.trackId)));
    const apps = await lookupVisionApps([...matches, ...featured], country);
    const query = term.toLowerCase();
    return apps.filter(app => matches.has(app.id)
        || app.name.toLowerCase().includes(query) || app.artistName.toLowerCase().includes(query));
}

function normalizeVisionApp(item, country) {
    const attributes = item.attributes;
    const native = attributes?.platformAttributes?.xros;
    if (item.type !== 'apps' || !Array.isArray(attributes?.deviceFamilies) || !attributes.deviceFamilies.includes('realityDevice')
        || !/^[1-9]\d*$/.test(asText(native?.externalVersionId))) return null;

    const current = native.versionHistory?.find(entry =>
        asText(entry.externalVersionId) === asText(native.externalVersionId));
    const offer = native.offers?.[0];
    return normalizeApp({
        trackId: item.id,
        trackName: attributes.name,
        artistName: attributes.artistName,
        bundleId: native.bundleId,
        version: current?.versionDisplay,
        minimumOsVersion: native.minimumOSVersion,
        formattedPrice: offer?.priceFormatted,
        price: offer?.price,
        fileSizeBytes: offer?.assets?.[0]?.size,
        artworkUrl100: asText(native.artwork?.url).replace('{w}x{h}{c}.{f}', '128x128bb.jpg'),
        trackViewUrl: `https://apps.apple.com/${country}/app/id${item.id}?platform=vision`,
        currentVersionReleaseDate: current?.releaseDate || native.releaseDate,
    }, 'apple', 'vision');
}

async function lookupVisionApps(ids, country) {
    const unique = [...new Set(ids.map(asText).filter(id => /^\d+$/.test(id)))];
    const batches = [];
    for (let i = 0; i < unique.length; i += 100) {
        batches.push(catalogClient.get(`https://apps.apple.com/api/apps/v1/catalog/${country}/apps`, {
            params: {
                ids: unique.slice(i, i + 100).join(','),
                platform: 'realityDevice',
                extend: 'versionHistory',
                l: catalogLocale().replace('_', '-'),
            },
            maxRedirects: 0,
        }));
    }
    const byId = new Map();
    for (const {data} of await Promise.all(batches)) {
        for (const item of data.data) {
            if (item.href && item.href.split('?')[0] !== `/v1/catalog/${country}/apps/${item.id}`) continue;
            const app = normalizeVisionApp(item, country);
            if (app) byId.set(app.id, app);
        }
    }
    return unique.map(id => byId.get(id)).filter(Boolean);
}

async function lookupAppsByIds(ids, {country = 'cn', platform = 'iphone'} = {}) {
    if (!ids.length) return [];
    const cleanPlatform = normalizeSearchPlatform(platform);
    if (cleanPlatform === 'vision') return lookupVisionApps(ids, asText(country).toLowerCase() || 'cn');

    const {data} = await catalogClient.get('https://itunes.apple.com/lookup', {
        params: {
            id: ids.join(','),
            country,
            entity: searchEntityForPlatform(cleanPlatform),
        },
    });

    const rawResults = Array.isArray(data.results) ? data.results : [];
    const apps = rawResults.map(item => normalizeApp(item, 'apple', cleanPlatform));
    const byId = new Map(apps.map(app => [app.id, app]));
    return ids.map(id => byId.get(id)).filter(Boolean);
}

// 查询 App 是否免费（用于「付费且未购买的 App 不主动申请购买许可」的兜底判断）。
// 返回 {isFree, formattedPrice}，查不到时返回 null（调用方自行决定默认策略）。
async function appPriceInfo(appId, {country = 'us'} = {}) {
    try {
        const {data} = await catalogClient.get('https://itunes.apple.com/lookup', {
            params: {id: appId, country, entity: 'software'},
        });
        const item = Array.isArray(data.results) ? data.results[0] : null;
        if (!item) return null;
        const numericPrice = Number(item.price);
        const formatted = asText(item.formattedPrice);
        const isFree = (Number.isFinite(numericPrice) && numericPrice <= 0)
            || (formatted !== '' && !/\d/.test(formatted));
        return {isFree, formattedPrice: formatted};
    } catch {
        return null;
    }
}

function extractStorefrontVersionId(html, appId) {
    const targetId = asText(appId);
    const text = asText(html);
    const pattern = /buyParams["']?\s*:\s*["']([^"']+)["']/g;
    let match;
    while ((match = pattern.exec(text)) !== null) {
        const encoded = match[1]
            .replace(/\\u0026/gi, '&')
            .replace(/&amp;/gi, '&')
            .replace(/\\\//g, '/');
        const params = new URLSearchParams(encoded);
        if (params.get('salableAdamId') !== targetId) continue;
        if ((params.get('productType') || 'C') !== 'C') continue;
        const versionId = asText(params.get('appExtVrsId'));
        if (/^\d+$/.test(versionId)) return versionId;
    }
    return '';
}

// Apple 的历史接口会对部分第三方 App 返回 status=0 + 空 songList。
// 此时从官方 App Store 产品页读取当前 external version ID，至少保留当前版本入口。
async function storefrontCurrentVersion(appId, {country = 'us'} = {}) {
    const cleanCountry = asText(country).toLowerCase() || 'us';
    try {
        const [pageResponse, lookupResponse] = await Promise.all([
            catalogClient.get(`https://apps.apple.com/${cleanCountry}/app/id${encodeURIComponent(appId)}`, {
                headers: {'Accept': 'text/html,application/xhtml+xml'},
            }),
            catalogClient.get('https://itunes.apple.com/lookup', {
                params: {id: appId, country: cleanCountry, entity: 'software'},
            }),
        ]);
        const versionId = extractStorefrontVersionId(pageResponse.data, appId);
        if (!versionId) return null;
        const item = Array.isArray(lookupResponse.data?.results) ? lookupResponse.data.results[0] : null;
        return {
            appId: asText(appId),
            name: asText(item?.trackName || item?.trackCensoredName),
            latestVersion: asText(item?.version),
            latestVersionId: versionId,
            versionIds: [versionId],
            fallbackCurrentOnly: true,
        };
    } catch {
        return null;
    }
}

function extractPlatformVersion(data, appId) {
    const item = data?.results?.[asText(appId)];
    const offer = Array.isArray(item?.offers) ? item.offers[0] : null;
    if (!offer) return null;
    let versionId = asText(offer?.version?.externalId);
    if (!/^\d+$/.test(versionId)) {
        versionId = asText(new URLSearchParams(asText(offer.buyParams)).get('appExtVrsId'));
    }
    if (!/^\d+$/.test(versionId)) return null;
    return {
        appId: asText(appId),
        name: asText(item.name),
        latestVersion: asText(offer?.version?.display),
        latestVersionId: versionId,
        versionIds: [versionId],
        fallbackCurrentOnly: true,
    };
}

// Use Apple's platform catalog before parsing the public product page. Some
// App Store pages no longer embed buyParams, while the catalog still exposes
// the current external version ID used by StoreServices.
async function platformCurrentVersion(appId, {country = 'us', platform = 'iphone'} = {}) {
    const cleanCountry = asText(country).toLowerCase() || 'us';
    const preferred = platform === 'ipad' ? 'ipad' : 'iphone';
    const catalogs = [...new Set(['enterprisestore', preferred, 'iphone', 'ipad'])];
    for (const catalog of catalogs) {
        try {
            const {data} = await catalogClient.get(
                'https://uclient-api.itunes.apple.com/WebObjects/MZStorePlatform.woa/wa/lookup',
                {params: {version: 2, id: appId, p: 'mdm-lockup', caller: 'MDM', platform: catalog, cc: cleanCountry, l: 'en'}}
            );
            const result = extractPlatformVersion(data, appId);
            if (result) return result;
        } catch {
            // Try the next Apple catalog, then the public product page.
        }
    }
    return null;
}

async function officialCurrentVersion(appId, options = {}) {
    return await platformCurrentVersion(appId, options)
        || await storefrontCurrentVersion(appId, options);
}

async function lookupApp(appId, {country = 'cn', platform = 'iphone'} = {}) {
    const results = await lookupAppsByIds([asText(appId)], {country, platform});
    return {
        queryType: 'lookup',
        count: results.length,
        results,
    };
}

async function searchApps(term, {country = 'cn', platform = 'iphone', limit = 30} = {}) {
    const cleanPlatform = normalizeSearchPlatform(platform);
    const cleanLimit = Math.max(1, Math.min(Number(limit) || 30, 200));
    const appId = extractAppId(term);
    if (appId) {
        return lookupApp(appId, {country, platform: cleanPlatform});
    }

    if (cleanPlatform === 'vision') {
        const cleanCountry = asText(country).toLowerCase() || 'cn';
        const detailed = await discoverVisionApps(cleanCountry, asText(term));
        const results = detailed.slice(0, cleanLimit);
        return {
            queryType: 'search',
            count: detailed.length,
            results,
        };
    }

    const {data} = await catalogClient.get('https://itunes.apple.com/search', {
        params: {
            term,
            country,
            entity: searchEntityForPlatform(cleanPlatform),
            limit: cleanLimit,
        },
    });

    const rawResults = Array.isArray(data.results) ? data.results : [];
    const results = rawResults.slice(0, cleanLimit).map(item => normalizeApp(item, 'apple', cleanPlatform));
    return {
        queryType: 'search',
        count: results.length,
        results,
    };
}

async function fetchRankedRSSApps(country, platform = 'iphone') {
    const cleanPlatform = normalizeSearchPlatform(platform);
    const feedNames = cleanPlatform === 'ipad'
        ? ['topfreeipadapplications', 'toppaidipadapplications']
        : ['topfreeapplications', 'toppaidapplications'];
    const feeds = feedNames.map(name => ({
        url: `https://itunes.apple.com/${country}/rss/${name}/limit=100/json`,
        legacy: true,
    }));
    const feedResponses = await Promise.allSettled(
        feeds.map(feed => catalogClient.get(feed.url).then(response => ({...response, legacy: feed.legacy})))
    );
    const apps = [];
    const seen = new Set();

    for (const response of feedResponses) {
        if (response.status !== 'fulfilled') continue;
        const data = response.value.data;
        const results = response.value.legacy
            ? (Array.isArray(data?.feed?.entry) ? data.feed.entry : [])
            : (Array.isArray(data?.feed?.results) ? data.feed.results : []);
        for (const item of results) {
            const app = response.value.legacy ? normalizeLegacyRSSApp(item) : normalizeRSSApp(item);
            if (!app.id || seen.has(app.id)) continue;
            seen.add(app.id);
            apps.push(app);
        }
    }

    if (apps.length) return apps;

    const modernFeeds = ['top-free', 'top-paid'];
    const modernResponses = await Promise.allSettled(
        modernFeeds.map(feed => catalogClient.get(`https://rss.applemarketingtools.com/api/v2/${country}/apps/${feed}/100/apps.json`))
    );

    for (const response of modernResponses) {
        if (response.status !== 'fulfilled') continue;
        const results = Array.isArray(response.value.data?.feed?.results) ? response.value.data.feed.results : [];
        for (const item of results) {
            const app = normalizeRSSApp(item);
            if (!app.id || seen.has(app.id)) continue;
            seen.add(app.id);
            apps.push(app);
        }
    }

    return apps;
}

async function featuredApps({country = 'cn', platform = 'iphone', limit = 30, offset = 0} = {}) {
    const cleanCountry = asText(country).toLowerCase() || 'cn';
    const cleanPlatform = normalizeSearchPlatform(platform);
    const cleanLimit = Math.max(1, Math.min(Number(limit) || 30, 200));
    const cleanOffset = Math.max(0, Number(offset) || 0);

    if (cleanPlatform === 'vision') {
        const apps = await discoverVisionApps(cleanCountry);
        const results = apps.slice(cleanOffset, cleanOffset + cleanLimit);
        return {
            queryType: 'featured',
            count: apps.length,
            offset: cleanOffset,
            limit: cleanLimit,
            hasMore: cleanOffset + cleanLimit < apps.length,
            results,
        };
    }

    const apps = await fetchRankedRSSApps(cleanCountry, cleanPlatform);
    const results = apps.slice(cleanOffset, cleanOffset + cleanLimit);

    // 榜单 RSS 不含体积/版本等字段，用 lookup 批量补全本页 App 的真实大小（右侧显示体积而非排名）。
    try {
        const detailed = await lookupAppsByIds(results.map(app => app.id).filter(Boolean), {country: cleanCountry, platform: cleanPlatform});
        const byId = new Map(detailed.map(app => [app.id, app]));
        for (const app of results) {
            const full = byId.get(app.id);
            if (!full) continue;
            if (!app.fileSizeBytes) app.fileSizeBytes = full.fileSizeBytes;
            if (!app.version) app.version = full.version;
            if (!app.bundleId) app.bundleId = full.bundleId;
            if (!app.price) app.price = full.price;
            if (!app.minimumOsVersion) app.minimumOsVersion = full.minimumOsVersion;
        }
    } catch {
        // lookup 失败不致命：仍返回榜单基础信息（右侧大小留空）。
    }

    return {
        queryType: 'featured',
        count: apps.length,
        offset: cleanOffset,
        limit: cleanLimit,
        hasMore: cleanOffset + cleanLimit < apps.length,
        results,
    };
}

function bytesToSize(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let size = value;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
        size /= 1024;
        unitIndex += 1;
    }
    return `${size.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function normalizeVersionRecord(item, source) {
    const versionId = asText(item.external_identifier ?? item.versionId ?? item.version_id ?? item.id);
    const version = firstLine(item.bundle_version ?? item.version ?? item.bundleShortVersionString);
    const date = asText(item.created_at ?? item.createTime ?? item.updateTime ?? item.date ?? item.time);
    const sizeValue = item.size ?? item.fileSize ?? item.fileSizeBytes;
    const size = typeof sizeValue === 'number' ? bytesToSize(sizeValue) : asText(sizeValue);

    if (!versionId || !version) return null;
    if (!/\d/.test(version) || version.length > 64) return null;

    return {
        id: `${source}-${versionId}-${version}`,
        version,
        versionId,
        date,
        size,
        source,
    };
}

function dedupeVersions(records) {
    const seen = new Set();
    const result = [];
    for (const record of records) {
        const key = `${record.versionId}:${record.version}`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(record);
    }
    return result;
}

async function fetchTimbrdVersions(appId) {
    const {data} = await catalogClient.get('https://api.timbrd.com/apple/app-version/index.php', {
        params: {id: appId},
    });

    const items = Array.isArray(data) ? data : [];
    return items
        .map(item => normalizeVersionRecord(item, 'timbrd'))
        .filter(Boolean)
        .reverse();
}

async function fetchAgzyVersions(appId) {
    const {data} = await catalogClient.get('https://app.agzy.cn/searchVersion', {
        params: {appid: appId},
    });

    const items = Array.isArray(data?.data) ? data.data : [];
    return items
        .map(item => normalizeVersionRecord(item, 'agzy'))
        .filter(Boolean);
}

async function fetchBilinVersions(appId) {
    const {data} = await catalogClient.get(`https://apis.bilin.eu.org/history/${encodeURIComponent(appId)}`);
    const items = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
    return items
        .map(item => normalizeVersionRecord(item, 'bilin'))
        .filter(Boolean);
}

async function runProvider(provider, appId) {
    switch (provider) {
    case 'timbrd':
        return fetchTimbrdVersions(appId);
    case 'agzy':
        return fetchAgzyVersions(appId);
    case 'bilin':
        return fetchBilinVersions(appId);
    default:
        throw new Error(t('unknown_provider', {provider}));
    }
}

async function fetchVersions(appId, {provider = 'auto'} = {}) {
    const providers = provider === 'auto' ? ['timbrd', 'agzy', 'bilin'] : [provider];
    const errors = [];

    for (const name of providers) {
        try {
            const versions = dedupeVersions(await runProvider(name, appId));
            if (versions.length > 0) {
                return {
                    appId: asText(appId),
                    provider: name,
                    count: versions.length,
                    versions,
                    errors,
                };
            }
            errors.push(`${name}: 没有返回历史版本`);
        } catch (error) {
            errors.push(`${name}: ${error.message || String(error)}`);
        }
    }

    return {
        appId: asText(appId),
        provider: provider === 'auto' ? 'auto' : providers[0],
        count: 0,
        versions: [],
        errors,
    };
}

export {
    extractAppId,
    featuredApps,
    appPriceInfo,
    extractStorefrontVersionId,
    extractPlatformVersion,
    platformCurrentVersion,
    officialCurrentVersion,
    storefrontCurrentVersion,
    lookupApp,
    searchApps,
    fetchVersions,
};
