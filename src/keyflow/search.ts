import type { ReferenceSource } from '../document/model';

export interface ReferenceSearchResult {
  id: string;
  title: string;
  creator?: string;
  license?: string;
  landing: string;
  preview: string;
  asset: string;
  width?: number;
  height?: number;
  source: Exclude<ReferenceSource, 'upload'>;
}

type Fetcher = typeof fetch;
const clean = (value: unknown) => typeof value === 'string'
  ? value.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&#39;/g, "'").replace(/&quot;/gi, '"').replace(/\s+/g, ' ').trim()
  : undefined;

/** Search Openverse's anonymous public image endpoint. */
export async function searchOpenverse(query: string, fetcher: Fetcher = fetch): Promise<ReferenceSearchResult[]> {
  const url = new URL('https://api.openverse.org/v1/images/');
  url.searchParams.set('q', query.trim()); url.searchParams.set('page_size', '24'); url.searchParams.set('mature', 'false');
  const response = await fetcher(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Openverse search failed (${response.status}).`);
  const body = await response.json() as { results?: Array<Record<string, unknown>> };
  return (body.results ?? []).flatMap((item) => {
    const id = clean(item.id), preview = clean(item.thumbnail), asset = clean(item.url), landing = clean(item.foreign_landing_url);
    if (!id || !preview || !asset || !landing) return [];
    return [{ id: `openverse:${id}`, title: clean(item.title) || 'untitled image', creator: clean(item.creator),
      license: [clean(item.license)?.toUpperCase(), clean(item.license_version)].filter(Boolean).join(' ') || undefined,
      landing, preview, asset, width: Number(item.width) || undefined, height: Number(item.height) || undefined, source: 'openverse' as const }];
  });
}

/** Search file pages on Wikimedia Commons and request a browser-safe thumbnail plus attribution. */
export async function searchWikimedia(query: string, fetcher: Fetcher = fetch): Promise<ReferenceSearchResult[]> {
  const url = new URL('https://commons.wikimedia.org/w/api.php');
  const params: Record<string, string> = {
    action: 'query', format: 'json', formatversion: '2', origin: '*', generator: 'search',
    gsrsearch: query.trim(), gsrnamespace: '6', gsrlimit: '24', prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1280',
    iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl|Credit|ImageDescription'
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetcher(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Wikimedia Commons search failed (${response.status}).`);
  const body = await response.json() as { query?: { pages?: Array<Record<string, unknown>> } };
  return (body.query?.pages ?? []).flatMap((page) => {
    const info = (page.imageinfo as Array<Record<string, unknown>> | undefined)?.[0], metadata = info?.extmetadata as Record<string, { value?: string }> | undefined;
    const preview = clean(info?.thumburl), asset = clean(info?.url), landing = clean(info?.descriptionurl), pageid = Number(page.pageid);
    if (!preview || !asset || !landing || !pageid) return [];
    return [{ id: `wikimedia:${pageid}`, title: clean(page.title)?.replace(/^File:/, '') || 'untitled image',
      creator: clean(metadata?.Artist?.value) || clean(metadata?.Credit?.value), license: clean(metadata?.LicenseShortName?.value),
      landing, preview, asset, width: Number(info?.width) || undefined, height: Number(info?.height) || undefined, source: 'wikimedia' as const }];
  });
}

/** Fetch a chosen result as an image Blob, falling back to the service thumbnail when the original host blocks CORS. */
export async function fetchReferenceResult(result: ReferenceSearchResult, fetcher: Fetcher = fetch) {
  let last: unknown;
  for (const url of [result.asset, result.preview]) {
    try {
      const response = await fetcher(url);
      if (!response.ok) throw new Error(`${response.status}`);
      const blob = await response.blob();
      if (!blob.type.startsWith('image/')) throw new Error('the result was not an image');
      return blob;
    } catch (error) { last = error; }
  }
  throw new Error(`the selected image could not be downloaded${last ? `: ${last instanceof Error ? last.message : String(last)}` : ''}.`);
}
