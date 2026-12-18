#!/usr/bin/env node
/**
 * 晨昏线 · 新闻采集器
 *
 * 设计原则：
 * 1. 只抓取公开 RSS/Atom 源，不抓正文、不绕过付费墙；
 * 2. 每次请求前检查 robots.txt，并遵守 Crawl-delay；
 * 3. 相同文章使用 canonical URL 的哈希作为稳定 ID，便于维护已读与更新状态；
 * 4. 每次运行检测内容变更与原文失效，并清理 7 天前的数据；
 * 5. 不使用任何密钥或 AI 接口，摘要由 RSS 描述清洗、截断得到。
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { XMLParser } from 'fast-xml-parser';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = path.join(ROOT, 'config', 'feeds.json');
const DATA_PATH = path.join(ROOT, 'data', 'news.json');
const SITE_URL = process.env.SITE_URL || 'https://github.com/hai1995/look-news';
const USER_AGENT = `ChenhunNewsBot/1.0 (+${SITE_URL}; RSS reader; respects robots.txt)`;
const USER_AGENT_TOKEN = 'chenhunnewsbot';
const DAY = 86_400_000;
const NOW = new Date();
const NOW_ISO = NOW.toISOString();

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
  parseTagValue: false,
  processEntities: {
    enabled: true,
    maxTotalExpansions: 50_000,
    maxExpandedLength: 2_000_000,
  },
  htmlEntities: true,
});

const robotsCache = new Map();
const hostGate = new Map();

const TRACKING_PARAM = /^(utm_|spm|scm|from$|from_|source$|ref$|ref_|fbclid$|gclid$|yclid$|msclkid$|mc_cid$|mc_eid$|igshid$|share_|timestamp$|unique_k$|s_r$|s_trans$)/i;

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function textOf(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).find(Boolean) || '';
  if (typeof node === 'object') {
    if (node['#text'] != null) return String(node['#text']);
    if (node['@_href'] != null) return String(node['@_href']);
  }
  return '';
}

function decodeEntities(input) {
  const named = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    ndash: '–', mdash: '—', hellip: '…', middot: '·', bull: '•',
    lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
    copy: '©', reg: '®', trade: '™', times: '×', laquo: '«', raquo: '»',
    eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä',
  };
  return String(input)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name) => named[name.toLowerCase()] ?? match);
}

function cleanHtml(input) {
  let text = String(input || '');
  text = text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ');
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/<br\s*\/?>/gi, ' ');
  text = text.replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, ' ');
  text = text.replace(/<[^>]+>/g, ' ');
  text = decodeEntities(text);
  return text.replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim();
}

function cleanTitle(raw, sourceName) {
  let title = cleanHtml(raw);
  title = title.replace(/^【[^】]{1,12}】\s*/, '');
  if (sourceName) {
    const escaped = sourceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const suffix = new RegExp(`\\s*[-–—|·_]\\s*${escaped}\\s*$`, 'i');
    title = title.replace(suffix, '');
  }
  return title.trim();
}

function hasChinese(text) {
  return /[\u3400-\u9fff]/.test(String(text || ''));
}

function excerpt(raw, maxLength = 170) {
  let text = String(raw || '').trim();
  if (!text) return '';

  text = text.replace(/^>\s*/, '');
  text = text.replace(/^[\s。，、；：！？,.;:!?]+/, '');
  text = text.replace(/文章代表作者个人观点\s*(?:\.{3}|…)?/g, '');
  if (/下载少数派客户端|关注少数派公众号|解锁全新阅读体验/.test(text) && text.length < 160) {
    text = '';
  }

  const junkPatterns = [
    /\s*The post .+? appeared first on .+?\.?\s*$/i,
    /\s*(阅读全文|阅读原文|查看全文|点击查看|原文链接)[。.!！]?\s*$/,
    /\s*本文(?:来自|首发于)[^。]{0,40}。?\s*$/,
    /\s*(?:关注|订阅)(?:我们|公众号)[^。]{0,50}。?\s*$/,
  ];
  for (const pattern of junkPatterns) text = text.replace(pattern, '');

  if (text.length <= maxLength) return text;

  const window = text.slice(0, maxLength);
  const sentence = Math.max(
    window.lastIndexOf('。'),
    window.lastIndexOf('！'),
    window.lastIndexOf('？'),
    window.lastIndexOf('；'),
    window.lastIndexOf('! '),
    window.lastIndexOf('? '),
    window.lastIndexOf('. '),
  );
  if (sentence >= Math.floor(maxLength * 0.45)) {
    return window.slice(0, sentence + 1).trim();
  }
  return `${window.slice(0, maxLength - 1).trim()}…`;
}

function parseDate(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.getTime() > NOW.getTime() ? new Date(NOW.getTime()) : date;
  }
  let text = String(value).trim();
  let date = new Date(text);
  if (Number.isNaN(date.getTime())) {
    text = text.replace(/\s+/g, '');
    date = new Date(text);
  }
  if (Number.isNaN(date.getTime())) return null;
  return date.getTime() > NOW.getTime() ? new Date(NOW.getTime()) : date;
}

function sha1(value, length = 16) {
  return createHash('sha1').update(value).digest('hex').slice(0, length);
}

function canonicalizeUrl(raw, base) {
  if (!raw) return '';
  try {
    const url = new URL(String(raw).trim(), base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
    }
    if (url.pathname !== '/' && url.pathname.endsWith('/')) {
      url.pathname = url.pathname.replace(/\/+$/, '');
    }
    return url.toString();
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------ */
/* robots.txt                                                          */
/* ------------------------------------------------------------------ */

function parseRobots(text) {
  const groups = [];
  let current = null;
  let expectingAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      if (!current || !expectingAgent) {
        current = { agents: [], rules: [], crawlDelay: 0 };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      expectingAgent = true;
      continue;
    }

    expectingAgent = false;
    if (!current) continue;
    if (key === 'allow' || key === 'disallow') {
      if (value) current.rules.push({ type: key, path: value });
    } else if (key === 'crawl-delay') {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds > 0) {
        current.crawlDelay = Math.min(seconds * 1000, 10_000);
      }
    }
  }

  return groups;
}

function compileRule(rulePath) {
  const anchored = rulePath.endsWith('$');
  const body = anchored ? rulePath.slice(0, -1) : rulePath;
  const pattern = body
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${pattern}${anchored ? '$' : ''}`);
}

function isPathAllowed(rules, pathAndQuery) {
  let best = null;
  for (const rule of rules) {
    if (!compileRule(rule.path).test(pathAndQuery)) continue;
    const weight = rule.path.replace(/\$$/, '').replace(/\*/g, '').length;
    if (!best || weight > best.weight || (weight === best.weight && rule.type === 'allow')) {
      best = { type: rule.type, weight };
    }
  }
  return best ? best.type === 'allow' : true;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15_000) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { redirect: 'follow', ...options, signal: controller.signal });
      if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
        await sleep(response.status === 429 ? 2_500 : 1_800);
        continue;
      }
      return response;
    } catch (error) {
      if (attempt === 1) throw error;
      await sleep(1_800);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('请求失败');
}

async function getRobots(origin) {
  if (robotsCache.has(origin)) return robotsCache.get(origin);

  let result;
  try {
    const response = await fetchWithTimeout(
      `${origin}/robots.txt`,
      { headers: { 'user-agent': USER_AGENT, accept: 'text/plain, */*' } },
      10_000,
    );

    if (response.status === 200) {
      const groups = parseRobots(await response.text());
      const specific = groups.filter((group) =>
        group.agents.some(
          (agent) => agent !== '*' && (agent === USER_AGENT_TOKEN || USER_AGENT_TOKEN.startsWith(agent) || agent.startsWith(USER_AGENT_TOKEN)),
        ),
      );
      const wildcard = groups.filter((group) => group.agents.includes('*'));
      const chosen = specific.length ? specific : wildcard;
      result = {
        rules: chosen.flatMap((group) => group.rules),
        crawlDelay: Math.max(0, ...chosen.map((group) => group.crawlDelay || 0)),
        policy: 'parsed',
      };
    } else if (response.status === 404 || (response.status >= 400 && response.status < 500 && ![401, 403, 429].includes(response.status))) {
      result = { rules: [], crawlDelay: 0, policy: 'allow' };
    } else {
      result = { rules: [{ type: 'disallow', path: '/' }], crawlDelay: 0, policy: `blocked-${response.status}` };
    }
  } catch {
    result = { rules: [{ type: 'disallow', path: '/' }], crawlDelay: 0, policy: 'unreachable' };
  }

  robotsCache.set(origin, result);
  return result;
}

async function checkRobots(targetUrl) {
  const url = new URL(targetUrl);
  const robots = await getRobots(url.origin);
  return {
    allowed: isPathAllowed(robots.rules, `${url.pathname}${url.search}`),
    crawlDelay: robots.crawlDelay,
    policy: robots.policy,
  };
}

async function politelyFetch(targetUrl, options, timeoutMs, minimumDelay) {
  const host = new URL(targetUrl).host;
  const last = hostGate.get(host) || 0;
  const wait = Math.max(0, last + minimumDelay - Date.now());
  if (wait > 0) await sleep(wait);
  hostGate.set(host, Date.now());
  return fetchWithTimeout(targetUrl, options, timeoutMs);
}

/* ------------------------------------------------------------------ */
/* RSS / Atom 解析                                                     */
/* ------------------------------------------------------------------ */

function extractLink(item, feedUrl) {
  if (typeof item.link === 'string') return item.link;
  if (item.link && typeof item.link === 'object') {
    const candidates = asArray(item.link);
    const alternate = candidates.find((entry) => !entry['@_rel'] || entry['@_rel'] === 'alternate');
    const href = alternate?.['@_href'] || candidates[0]?.['@_href'];
    if (href) return href;
    const text = textOf(item.link);
    if (text) return text;
  }
  if (item.guid && typeof item.guid === 'object' && item.guid['@_isPermaLink'] !== 'false') {
    return textOf(item.guid);
  }
  if (typeof item.guid === 'string') return item.guid;
  if (item.id) return textOf(item.id);
  return feedUrl;
}

function parseFeed(xml, feed) {
  const document = parser.parse(xml);
  let rawItems = null;

  if (document.rss?.channel) {
    rawItems = asArray(document.rss.channel.item);
  } else if (document.feed) {
    rawItems = asArray(document.feed.entry);
  } else if (document['rdf:RDF']) {
    rawItems = asArray(document['rdf:RDF'].item);
  } else if (document.RDF) {
    rawItems = asArray(document.RDF.item);
  }

  if (rawItems === null) throw new Error('INVALID_FEED');

  const items = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;

    const title = cleanTitle(textOf(raw.title), feed.name);
    const url = canonicalizeUrl(extractLink(raw, feed.url), feed.url);
    if (!title || !url || !hasChinese(title)) continue;

    const summarySource =
      textOf(raw['content:encoded']) ||
      textOf(raw.description) ||
      textOf(raw.summary) ||
      textOf(raw.content);
    let summaryText = cleanHtml(summarySource);
    if (summaryText.startsWith(title)) {
      summaryText = summaryText.slice(title.length).replace(/^[\s:：\-—|·]+/, '');
    }
    summaryText = summaryText
      .replace(/^Matrix首页推荐\s*/, '')
      .replace(/^Matrix是少数派的写作社区[^。]*。/, '')
      .replace(/^我们会不定期挑选Matrix最优质的文章[^。]*。/, '')
      .trim();
    const summary = excerpt(summaryText);
    const parsedDate = feed.useFetchTime
      ? null
      : parseDate(textOf(raw.pubDate) || textOf(raw.published) || textOf(raw.updated) || textOf(raw['dc:date']));
    const date = parsedDate || (feed.useFetchTime ? new Date(NOW.getTime()) : null);

    items.push({ title, url, summary, date, assumedDate: !parsedDate });
  }

  return items;
}

function buildJsonEntries(list, feed, pick) {
  const items = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;

    const picked = pick(raw);
    if (!picked) continue;
    const title = cleanTitle(picked.title || '', feed.name);
    const url = canonicalizeUrl(picked.url || '', feed.url);
    if (!title || !url || !hasChinese(title)) continue;

    const parsedDate = feed.useFetchTime ? null : parseDate(picked.date);
    const date = parsedDate || (feed.useFetchTime ? new Date(NOW.getTime()) : null);
    if (!date) continue;

    items.push({
      title,
      url,
      summary: excerpt(cleanHtml(picked.summary || '')),
      date,
      assumedDate: !parsedDate,
    });
  }
  return items;
}

const JSON_PARSERS = {
  sina(payload, feed) {
    const list = payload?.result?.data;
    if (!Array.isArray(list)) throw new Error('INVALID_FEED');
    return buildJsonEntries(list, feed, (raw) => ({
      title: raw.title || raw.stitle,
      url: raw.url || raw.wapurl,
      summary: raw.intro || raw.summary || raw.wapsummary,
      date: Number(raw.ctime || raw.mtime) * 1000,
    }));
  },
  baiduBoard(payload, feed) {
    const list = payload?.data?.cards?.[0]?.content?.[0]?.content;
    if (!Array.isArray(list)) throw new Error('INVALID_FEED');
    return buildJsonEntries(list, feed, (raw) => ({
      title: raw.title || raw.word,
      url: raw.url,
      summary: Array.isArray(raw.desc) ? raw.desc.join(' · ') : raw.desc,
      date: null,
    }));
  },
  bilibiliHot(payload, feed) {
    const list = payload?.list;
    if (!Array.isArray(list)) throw new Error('INVALID_FEED');
    return buildJsonEntries(list, feed, (raw) => {
      const keyword = raw.keyword || raw.show_name;
      if (!keyword) return null;
      return {
        title: keyword,
        url: `https://search.bilibili.com/all?keyword=${encodeURIComponent(keyword)}`,
        summary: '',
        date: null,
      };
    });
  },
  maoyanHot(payload, feed) {
    const list = payload?.movieList;
    if (!Array.isArray(list)) throw new Error('INVALID_FEED');
    return buildJsonEntries(list, feed, (raw) => {
      const details = [];
      if (raw.star) details.push(`主演：${raw.star}`);
      if (raw.rt) details.push(`${raw.rt} 上映`);
      return {
        title: raw.nm,
        url: raw.id ? `https://www.maoyan.com/films/${raw.id}` : '',
        summary: details.join(' · '),
        date: null,
      };
    });
  },
};

function parseJsonFeed(payload, feed) {
  const parse = JSON_PARSERS[feed.parser || 'sina'];
  if (!parse) throw new Error('INVALID_FEED');
  return parse(payload, feed);
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

async function main() {
  const config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'));
  const windowDays = Number(config.windowDays) || 7;
  const maxItems = Number(config.maxItems) || 600;
  const requestDelay = Number(config.requestDelayMs) || 1_200;
  const maxDeletionChecks = Number(config.maxDeletionChecks) || 10;
  const cutoff = NOW.getTime() - windowDays * DAY;
  const configuredIds = new Set(config.feeds.map((feed) => feed.id));

  let store = { items: [] };
  try {
    const existing = JSON.parse(await fs.readFile(DATA_PATH, 'utf8'));
    if (Array.isArray(existing.items)) store = existing;
  } catch {
    console.log('[init] 没有历史数据，从空库开始');
  }

  const byId = new Map(store.items.filter((item) => item?.id).map((item) => [item.id, item]));
  const touched = new Set();
  const feedStatus = [];
  let added = 0;
  let updated = 0;
  let deleted = 0;

  console.log(`[start] ${NOW_ISO} · ${config.feeds.length} 个信息源 · 保留 ${windowDays} 天`);

  for (const feed of config.feeds) {
    let result;
    try {
      const gate = await checkRobots(feed.url);
      if (!gate.allowed) {
        result = { ok: false, error: `robots.txt 不允许抓取（${gate.policy}）`, count: 0 };
      } else {
        const response = await politelyFetch(
          feed.url,
          {
            headers: {
              'user-agent': USER_AGENT,
              accept: feed.type === 'json'
                ? 'application/json, */*;q=0.5'
                : 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5',
            },
          },
          15_000,
          Math.max(requestDelay, gate.crawlDelay),
        );

        if (!response.ok) {
          result = { ok: false, error: `HTTP ${response.status}`, count: 0 };
        } else {
          const xml = await response.text();
          if (xml.length > 5_000_000) {
            result = { ok: false, error: '响应体过大，已跳过', count: 0 };
          } else {
            let parsed;
            if (feed.type === 'json') {
              let payload;
              try {
                payload = JSON.parse(xml);
              } catch {
                throw new Error('INVALID_FEED');
              }
              parsed = parseJsonFeed(payload, feed);
            } else {
              parsed = parseFeed(xml, feed);
            }
            parsed = parsed.filter((entry) => entry.date && entry.date.getTime() >= cutoff);
            for (const entry of parsed) {
              const id = sha1(entry.url, 12);
              const contentHash = sha1(`${entry.title}\n${entry.summary}`, 16);
              const publishedAt = entry.date.toISOString();
              const previous = byId.get(id);

              if (!previous) {
                byId.set(id, {
                  id,
                  title: entry.title,
                  summary: entry.summary,
                  url: entry.url,
                  source: feed.name,
                  sourceId: feed.id,
                  category: feed.category,
                  publishedAt,
                  firstSeenAt: NOW_ISO,
                  missingSince: null,
                  updatedAt: null,
                  contentHash,
                  revisions: 0,
                  deleted: false,
                  deletedAt: null,
                  lastCheckedAt: null,
                });
                added += 1;
              } else {
                const changed = previous.contentHash !== contentHash;
                previous.title = entry.title;
                previous.summary = entry.summary;
                previous.url = entry.url;
                previous.source = feed.name;
                previous.sourceId = feed.id;
                previous.category = feed.category;
                if (!entry.assumedDate) previous.publishedAt = publishedAt;
                previous.missingSince = null;
                previous.deleted = false;
                if ('lastSeenAt' in previous) delete previous.lastSeenAt;
                previous.deletedAt = null;
                if (changed) {
                  previous.contentHash = contentHash;
                  previous.updatedAt = NOW_ISO;
                  previous.revisions = (previous.revisions || 0) + 1;
                  updated += 1;
                }
              }
              touched.add(id);
            }
            result = { ok: true, count: parsed.length };
          }
        }
      }
    } catch (error) {
      const known = error?.message === 'INVALID_FEED';
      result = {
        ok: false,
        error: known
          ? (feed.type === 'json' ? '返回内容不是有效的 JSON 数据' : '返回内容不是有效的 RSS/Atom')
          : error.name === 'AbortError' ? '请求超时' : '网络异常',
        count: 0,
      };
    }

    feedStatus.push({
      id: feed.id,
      name: feed.name,
      category: feed.category,
      ok: result.ok,
      count: result.count,
      ...(result.error ? { error: result.error } : {}),
    });
    console.log(`${result.ok ? '[ok]' : '[skip]'} ${feed.name}${result.ok ? ` · ${result.count} 条` : ` · ${result.error}`}`);
  }

  /* 只在信息源本次抓取成功时记录“消失起点”，避免源临时失败造成误判 */
  const okSourceIds = new Set(feedStatus.filter((feed) => feed.ok).map((feed) => feed.id));
  for (const item of byId.values()) {
    if (touched.has(item.id)) continue;
    if (okSourceIds.has(item.sourceId) && !item.missingSince) {
      item.missingSince = NOW_ISO;
    }
    if ('lastSeenAt' in item) delete item.lastSeenAt;
  }

  /* 原文失效检测：只对已从信息源消失超过 36 小时、且 24 小时未检查过的条目做少量 HEAD 请求 */
  const deletionCandidates = [...byId.values()]
    .filter((item) => {
      if (item.deleted || !item.missingSince) return false;
      const missingAt = Date.parse(item.missingSince);
      if (!Number.isFinite(missingAt) || NOW.getTime() - missingAt <= 36 * 3_600_000) return false;
      const checkedAt = Date.parse(item.lastCheckedAt || 0);
      return !checkedAt || NOW.getTime() - checkedAt > DAY;
    })
    .sort((a, b) => Date.parse(a.missingSince) - Date.parse(b.missingSince))
    .slice(0, maxDeletionChecks);

  for (const item of deletionCandidates) {
    try {
      const gate = await checkRobots(item.url);
      item.lastCheckedAt = NOW_ISO;
      if (!gate.allowed) continue;

      const response = await politelyFetch(
        item.url,
        { method: 'HEAD', headers: { 'user-agent': USER_AGENT, accept: 'text/html, */*' } },
        10_000,
        Math.max(requestDelay, gate.crawlDelay),
      );
      if (response.status === 404 || response.status === 410) {
        item.deleted = true;
        item.deletedAt = NOW_ISO;
        deleted += 1;
      }
    } catch {
      item.lastCheckedAt = NOW_ISO;
    }
  }
  if (deletionCandidates.length) {
    console.log(`[check] 验证 ${deletionCandidates.length} 条疑似失效链接，发现 ${deleted} 条已删除`);
  }

  /* 清理：移除已下线信息源、非中文条目，并按发布 / 首次发现 / 最近更新时间保留 7 天 */
  let items = [...byId.values()];
  const beforePrune = items.length;
  items = items.filter((item) => {
    if (!configuredIds.has(item.sourceId) || !hasChinese(item.title)) return false;
    if (item.deleted) {
      return Date.parse(item.deletedAt || item.missingSince || item.firstSeenAt) >= cutoff;
    }
    const timestamps = [item.publishedAt, item.firstSeenAt, item.updatedAt]
      .map((value) => Date.parse(value))
      .filter(Number.isFinite);
    return timestamps.length > 0 && Math.max(...timestamps) >= cutoff;
  });
  const pruned = beforePrune - items.length;

  items.sort((a, b) => {
    const dateA = Date.parse(a.publishedAt || a.firstSeenAt);
    const dateB = Date.parse(b.publishedAt || b.firstSeenAt);
    return dateB - dateA;
  });

  /* 限额：categoryMaxItems 中的栏目各自独立限量，其余栏目共用 maxItems */
  const categoryLimits = new Map();
  for (const [category, limit] of Object.entries(config.categoryMaxItems || {})) {
    const value = Number(limit);
    if (Number.isFinite(value) && value > 0) categoryLimits.set(category, value);
  }
  const usedPerGroup = new Map();
  items = items.filter((item) => {
    const grouped = categoryLimits.has(item.category);
    const group = grouped ? item.category : '__default__';
    const limit = grouped ? categoryLimits.get(item.category) : maxItems;
    const used = usedPerGroup.get(group) || 0;
    if (used >= limit) return false;
    usedPerGroup.set(group, used + 1);
    return true;
  });

  const okFeeds = feedStatus.filter((feed) => feed.ok).length;
  const payload = {
    schemaVersion: 1,
    generatedAt: NOW_ISO,
    windowDays,
    counts: {
      total: items.filter((item) => !item.deleted).length,
      added,
      updated,
      deleted,
      pruned,
    },
    feeds: {
      total: feedStatus.length,
      ok: okFeeds,
      failed: feedStatus.filter((feed) => !feed.ok).map((feed) => ({ name: feed.name, reason: feed.error })),
    },
    sources: feedStatus.map(({ id, name, category, ok }) => ({ id, name, category, ok })),
    items,
  };

  await fs.mkdir(path.dirname(DATA_PATH), { recursive: true });
  const temporaryPath = `${DATA_PATH}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await fs.rename(temporaryPath, DATA_PATH);

  console.log(
    `[done] 新增 ${added} · 更新 ${updated} · 删除 ${deleted} · 清理 ${pruned} · 当前 ${payload.counts.total} 条 · 信息源 ${okFeeds}/${feedStatus.length}`,
  );
}

main().catch((error) => {
  console.error('[fatal]', error);
  process.exitCode = 1;
});
