const config = require('../config');
const { HttpError } = require('./HttpError');

/** Thin client for the public npm registry. */

/**
 * Trust model (docs/marketplace.md "Plugin verification & trust"):
 *  - official — the package lives in the org-controlled npm scope
 *    (@holai-org/…): only holai-org members with publish rights can put
 *    anything there, so distribution is under the organization's control;
 *  - approved — a community package vetted by the org and listed in the
 *    org-curated allowlist (one npm name per line of trust, fetched from
 *    the holai-org repo; unreachable = NOT approved, honest default);
 *  - null — everything else: installable, but explicitly "at own risk".
 */
const OFFICIAL_SCOPE = process.env.HOLO_OFFICIAL_SCOPE || '@holai-org/';
const APPROVED_URL =
  process.env.HOLO_APPROVED_URL ||
  'https://raw.githubusercontent.com/holai-org/holai/main/approved-plugins.json';
let _approved = null; // { at, list:Set }

async function approvedList() {
  if (_approved && Date.now() - _approved.at < 24 * 3600 * 1000) return _approved.list;
  try {
    const res = await fetch(APPROVED_URL, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const raw = Array.isArray(data) ? data : data.approved || [];
    _approved = { at: Date.now(), list: new Set(raw.map((x) => String(x))) };
  } catch {
    _approved = { at: Date.now(), list: new Set() };
  }
  return _approved.list;
}

/** 'official' | 'approved' | null — never throws (offline degrades to null) */
async function trustOf(name) {
  const n = String(name || '');
  if (n.startsWith(OFFICIAL_SCOPE)) return 'official';
  const list = await approvedList();
  return list.has(n) ? 'approved' : null;
}

async function searchPlugins(q = '', limit = 10) {
  const size = Math.min(Math.max(Number(limit) || 10, 1), 20);
  const text = `keywords:holai-plugin ${q}`.trim();
  const url = `${config.npmRegistry}/-/v1/search?text=${encodeURIComponent(text)}&size=${size}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new HttpError(502, `npm registry search failed with HTTP ${res.status}`);
  const data = await res.json();
  const out = [];
  for (const o of data.objects || []) {
    out.push({
      name: o.package.name,
      version: o.package.version,
      description: o.package.description || '',
      publisher: o.package.publisher?.username || o.package.author?.name || null,
      links: o.package.links || {},
      lastPublish: o.package.date,
      score: o.score?.final,
      trust: await trustOf(o.package.name),
    });
  }
  return out;
}

async function getPackage(name) {
  const res = await fetch(`${config.npmRegistry}/${encodeURIComponent(name)}`, {
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 404) throw new HttpError(404, `package "${name}" not found on npm`);
  if (!res.ok) throw new HttpError(502, `npm registry error ${res.status}`);
  return res.json();
}

async function latestVersion(name) {
  const data = await getPackage(name);
  return data['dist-tags']?.latest || null;
}

/** Resolves a name + optional exact/"^x.y.z" range to a concrete version + tarball. */
async function resolveSpec(name, versionRange) {
  const data = await getPackage(name);
  const latest = data['dist-tags']?.latest;
  let version = latest;
  if (versionRange && data.versions?.[versionRange]) {
    version = versionRange; // exact version pin
  } else if (versionRange && String(versionRange).startsWith('^')) {
    version = highestSameMajor(data.versions, String(versionRange).slice(1)) || latest;
  }
  const meta = data.versions?.[version] || {};
  if (!meta.dist?.tarball) throw new HttpError(404, `no resolvable version for ${name}@${versionRange || 'latest'}`);
  return { name, version, npmName: name, tarball: meta.dist.tarball, integrity: meta.dist.integrity || null, latest };
}

function highestSameMajor(versions, base) {
  const major = String(base).split('.')[0];
  const candidates = Object.keys(versions)
    .filter((v) => /^\d+\.\d+\.\d+$/.test(v) && v.split('.')[0] === major)
    .sort(compareSemver);
  return candidates[candidates.length - 1] || null;
}

function compareSemver(a, b) {
  const pa = String(a).split(/[.-]/).map(Number);
  const pb = String(b).split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

function isMajorBump(from, to) {
  return Number(String(from).split('.')[0]) !== Number(String(to).split('.')[0]);
}

module.exports = { searchPlugins, getPackage, latestVersion, resolveSpec, compareSemver, isMajorBump, trustOf, approvedList };
