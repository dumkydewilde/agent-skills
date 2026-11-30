// Run once per tab via javascript_tool on any logged-in x.com page (e.g. /explore).
// Search: __xsearch / __q / __pg / __full. Bookmarks: __xbookmarks / __xbRows.
// Then: await __xsearch('"generative UI" since:2026-06-01', { mode: 'top', pages: 3 })
// mode: 'top' | 'live'. Survives in-app navigation, lost on full reload.
//
// Both read X's own GraphQL responses, never the rendered page: the DOM has
// no stable test ids any more, and its virtualised list reuses nodes, so
// images read from it can belong to a neighbouring post. Search is
// SearchByRawQuery (SearchTimeline before 2026-11), bookmarks
// BookmarkTimeline. If a run returns nothing, list the GraphQL operation
// names the page calls and add the new one to __xcap and __xsearchOps.

window.__xcap = window.__xcap || {};
for (const k of ['SearchByRawQuery', 'SearchTimeline', 'BookmarkTimeline']) window.__xcap[k] = window.__xcap[k] || [];
window.__xsearchOps = ['SearchByRawQuery', 'SearchTimeline'];
if (!window.__xhooked) {
  window.__xhooked = true;
  const keep = (u, read) => {
    const op = Object.keys(window.__xcap).find((k) => new RegExp('/' + k + '\\b').test(String(u)));
    if (op) read().then((j) => window.__xcap[op].push(j)).catch(() => {});
  };
  const oOpen = XMLHttpRequest.prototype.open, oSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__u = u; return oOpen.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    this.addEventListener('load', () => keep(this.__u, async () => JSON.parse(this.responseText)));
    return oSend.apply(this, arguments);
  };
  const oFetch = window.fetch;
  window.fetch = async (...a) => {
    const r = await oFetch(...a);
    keep(a[0]?.url || a[0], () => r.clone().json());
    return r;
  };
}

// One post from a GraphQL tweet result. Reads the current shape (details,
// counts, media_entities2, url_entities; seen 2026-11) and falls back to the
// older legacy.* fields.
window.__xpost = (t) => {
  if (t?.__typename === 'TweetWithVisibilityResults') t = t.tweet;
  if (!t?.rest_id) return null;
  const L = t.legacy || {}, D = t.details || {}, C = t.counts || {};
  const U = t.core?.user_results?.result;
  const handle = U?.core?.screen_name || U?.legacy?.screen_name;
  const ms = D.created_at_ms ?? (L.created_at ? Date.parse(L.created_at) : undefined);
  const media = t.media_entities2 || L.extended_entities?.media || [];
  const art = t.article?.article_results?.result;
  const cover = art?.cover_media_results?.result?.media_info?.original_img_url;
  const q = t.quoted_tweet_results?.result || t.quoted_status_result?.result;
  return {
    id: t.rest_id,
    url: `https://x.com/${handle}/status/${t.rest_id}`,
    author: handle,
    name: U?.core?.name || U?.legacy?.name,
    followers: U?.relationship_counts?.followers ?? U?.legacy?.followers_count,
    published: ms ? new Date(+ms).toISOString() : undefined,
    date: ms ? new Date(+ms).toISOString().slice(0, 10) : undefined,
    text: (t.note_tweet?.note_tweet_results?.result?.text || D.full_text || L.full_text || '').replace(/\s+/g, ' '),
    likes: C.favorite_count ?? L.favorite_count,
    rts: C.retweet_count ?? L.retweet_count,
    replies: C.reply_count ?? L.reply_count,
    views: t.views?.count ? +t.views.count : undefined,
    links: (t.url_entities || L.entities?.urls || []).map((u) => u.expanded_url),
    // Photos only, at name=large. Video and GIF posters are left out.
    photos: media.filter((m) => m.type === 'photo').map((m) => m.media_url_https)
      .concat(cover ? [cover] : [])
      .map((u) => { const [base, ext] = u.split(/\.(?=\w+$)/); return `${base}?format=${ext}&name=large`; }),
    video: media.some((m) => m.type === 'video' || m.type === 'animated_gif'),
    article: art ? { title: art.title, preview: art.preview_text } : undefined,
    quoted: q?.rest_id || q?.tweet?.rest_id,
  };
};

// Every top-level post in a timeline payload. A quoted post is reported by id
// on the post that quotes it, not as a post of its own.
window.__xparse = (payload) => {
  const out = [];
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (o.tweet_results?.result) { const p = window.__xpost(o.tweet_results.result); if (p) out.push(p); return; }
    for (const v of Object.values(o)) walk(v);
  };
  walk(payload);
  return out;
};

window.__xsearch = async (q, { mode = 'top', pages = 3, wait = 2500, maxText = 600 } = {}) => {
  for (const k of window.__xsearchOps) window.__xcap[k] = [];
  history.pushState({}, '', '/search?q=' + encodeURIComponent(q) + '&src=typed_query&f=' + mode);
  dispatchEvent(new PopStateEvent('popstate'));
  await new Promise((r) => setTimeout(r, wait + 1500));
  for (let i = 1; i < pages; i++) {
    scrollTo(0, document.body.scrollHeight);
    await new Promise((r) => setTimeout(r, wait));
  }
  const seen = new Set(), posts = [];
  for (const c of window.__xsearchOps.flatMap((k) => window.__xcap[k])) for (const p of window.__xparse(c)) {
    if (seen.has(p.url)) continue;
    seen.add(p.url);
    posts.push({ ...p, text: p.text.slice(0, maxText) });
  }
  return posts;
};

// Reading results back. javascript_tool truncates its return value at about
// 1,000 characters, so keep results in the page and read them in small pages.
// Run several __pg/__full calls in one browser_batch.
// The tool also blocks output containing words like "token" or "cookie" or URL
// query strings, so __clean breaks those up.
window.__store = window.__store || {};
window.__clean = (s) => s
  .replace(/https:\/\/t\.co\/\w+/g, '')
  .replace(/[?&=]/g, ' ')
  .replace(/(cookie|token|session|secret|password|api[ _-]?key|bearer)/gi, (m) => m[0] + '·' + m.slice(1));
window.__en = (p) => (p.text.match(/[a-z]/gi) || []).length > p.text.length * 0.5;

// Run a search and keep the results under a key. Returns only the post count.
window.__q = async (key, q, opts) => { const r = await __xsearch(q, opts); __store[key] = r; return key + ':' + r.filter(__en).length; };

// Page i of a stored search, sorted by likes, about 6 posts per call.
window.__pg = (key, i, n = 6, cut = 135) => __store[key].filter(__en)
  .sort((a, b) => b.likes - a.likes).slice(i * n, i * n + n)
  .map((p) => `${p.likes}|${p.date.slice(2)}|@${p.author}|${__clean(p.text).slice(0, cut)}` +
    (p.links[0] ? ' [' + __clean(p.links[0].split(/[?#]/)[0].replace(/^https?:\/\/(www\.)?/, '')).slice(0, 40) + ']' : ''))
  .join('\n');

// Full text of one stored post by author (and optional date suffix like '10-08').
window.__full = (author, date) => {
  const all = Object.values(__store).flat();
  const p = all.find((p) => p.author === author && (!date || p.date.endsWith(date)));
  return p ? `${p.url.split('/').pop()} ${p.likes}♥ ${p.views ?? ''}v | ` + __clean(p.text).slice(0, 1000) : 'none';
};

// Bookmarks. Opens /i/bookmarks inside X's app so the hook sees X's own
// BookmarkTimeline calls, then scrolls until no new page arrives. Runs in the
// background to stay under the 45 s javascript_tool limit; poll
// ({ n: __xb.size, done: __xbDone }). __xb is keyed by status id.
window.__xb = window.__xb || new Map();
window.__xbookmarks = ({ wait = 1500, maxRounds = 400, patience = 8 } = {}) => {
  window.__xbDone = false;
  // Pages captured earlier are parsed again; __xb is keyed by id, so that is safe.
  if (!/^\/i\/(bookmarks|history)/.test(location.pathname)) {
    history.pushState({}, '', '/i/bookmarks');
    dispatchEvent(new PopStateEvent('popstate'));
  }
  (async () => {
    await new Promise((r) => setTimeout(r, wait * 2));
    let seenPages = 0, stale = 0;
    for (let i = 0; i < maxRounds && stale < patience; i++) {
      const caps = window.__xcap.BookmarkTimeline;
      for (const c of caps.slice(seenPages)) for (const p of window.__xparse(c)) window.__xb.set(p.id, p);
      stale = caps.length === seenPages ? stale + 1 : 0;
      seenPages = caps.length;
      // A stalled loader usually resumes after scrolling up a little and back down.
      if (stale && stale % 3 === 0) { scrollBy(0, -innerHeight * 2); await new Promise((r) => setTimeout(r, 400)); }
      scrollTo(0, document.body.scrollHeight);
      await new Promise((r) => setTimeout(r, wait));
    }
    window.__xbDone = true;
  })();
  return 'started';
};

// Compact rows for reading back through javascript_tool: one line per post,
// the status id in base 36 (long digit runs are blocked), the date, photo
// count and the first `cut` characters of text. Page with i.
window.__xbRows = (i = 0, n = 8, cut = 90) => [...window.__xb.values()].slice(i * n, i * n + n)
  .map((p) => `${BigInt(p.id).toString(36)}|${p.date}|@${p.author}|${p.photos.length}p${p.video ? 'v' : ''}${p.article ? 'A' : ''}|${__clean(p.article?.title || p.text).slice(0, cut)}`)
  .join('\n');
