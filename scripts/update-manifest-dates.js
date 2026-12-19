#!/usr/bin/env node
/**
 * Bakes each document's last GitHub commit date into manifest.json.
 *
 * manifest.json entries:
 *   legacy:  { "file.html": "description" }
 *   current: { "file.html": { "description": "...", "lastModified": "ISO-8601" } }
 *
 * Environment:
 *   GITHUB_TOKEN / GH_TOKEN  - optional; avoids unauthenticated rate limits
 *   GITHUB_REPOSITORY        - "owner/repo" (set automatically in Actions);
 *                              otherwise detected from .git/config
 */
"use strict";

const fs = require("fs");
const path = require("path");

const repoRoot = path.resolve(__dirname, "..");
const manifestPath = path.join(repoRoot, "manifest.json");

function detectRepo() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const cfg = fs.readFileSync(path.join(repoRoot, ".git", "config"), "utf8");
  const m = cfg.match(/github\.com[/:]([^/]+)\/([^.\s]+?)(\.git)?\s*$/m);
  if (!m) throw new Error("Cannot detect GitHub repository (set GITHUB_REPOSITORY)");
  return `${m[1]}/${m[2]}`;
}

function walk(dir, base = "") {
  let out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === ".github" || entry.name === "node_modules") continue;
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out = out.concat(walk(path.join(dir, entry.name), rel));
    } else if (
      /\.(html|pdf)$/i.test(entry.name) &&
      rel.toLowerCase() !== "index.html" &&
      rel.toLowerCase() !== "manifest.json"
    ) {
      out.push(rel);
    }
  }
  return out;
}

async function lastCommitDate(repo, filePath, token) {
  const url = `https://api.github.com/repos/${repo}/commits?path=${encodeURIComponent(filePath)}&per_page=1`;
  const res = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "manifest-date-baker",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}`);
  const arr = await res.json();
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const c = arr[0].commit || {};
  return (c.committer && c.committer.date) || (c.author && c.author.date) || null;
}

(async () => {
  const repo = detectRepo();
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
  console.log(`Repository: ${repo}${token ? " (authenticated)" : " (unauthenticated)"}`);

  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const manifest = {};
  for (const [file, entry] of Object.entries(raw)) {
    manifest[file] =
      typeof entry === "string"
        ? { description: entry, lastModified: null }
        : { description: entry.description || "", lastModified: entry.lastModified || null };
  }

  const files = walk(repoRoot);
  console.log(`Found ${files.length} document(s)`);
  let failures = 0;
  for (const f of files) {
    if (!manifest[f]) manifest[f] = { description: "", lastModified: null };
    try {
      const d = await lastCommitDate(repo, f, token);
      manifest[f].lastModified = d;
      console.log(`  ${d || "no commits"}  ${f}`);
    } catch (e) {
      failures++;
      console.warn(`  WARN ${f}: ${e.message} (keeping previous value)`);
    }
    await new Promise((r) => setTimeout(r, 150)); // be gentle with the API
  }

  const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(manifestPath, JSON.stringify(sorted, null, 2) + "\n");
  console.log(`Wrote ${Object.keys(sorted).length} entries to manifest.json (${failures} warning(s))`);
  process.exit(0);
})();
