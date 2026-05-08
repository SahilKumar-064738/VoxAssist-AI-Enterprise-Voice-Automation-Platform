/**
 * src/features/registry.js
 * ─────────────────────────────────────────────────────────────────────────────
 * FEATURE REGISTRY — Central hub for all agent features
 *
 * HOW IT WORKS:
 *   Each feature lives in its own file under /features/<name>/index.js
 *   The registry auto-loads them, validates their shape, and exposes them.
 *   To add a new feature: drop a folder + index.js — the registry finds it.
 *
 * FEATURE CONTRACT (each feature must export):
 *   {
 *     id:          string  — unique kebab-case id e.g. "language-support"
 *     name:        string  — human-readable name
 *     version:     string  — semver e.g. "1.0.0"
 *     description: string  — one-line description
 *     enabled:     boolean — can be overridden by env var FEATURE_<ID>=false
 *     handler:     async function(ctx) → result
 *     hooks?:      { beforeCall?, afterCall?, onError? }
 *   }
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

const path = require("path");
const fs   = require("fs");

const FEATURES_DIR = path.join(__dirname, "../../features");

// ── Loaded feature map: id → feature ────────────────────────────────────────
const _registry = new Map();

/**
 * Load all features from /features/ directory.
 * Called once at startup.
 */
function loadFeatures() {
  if (!fs.existsSync(FEATURES_DIR)) {
    console.warn("[Registry] Features directory not found:", FEATURES_DIR);
    return;
  }

  const folders = fs.readdirSync(FEATURES_DIR).filter((f) => {
    const full = path.join(FEATURES_DIR, f);
    // Only real directories with valid kebab-case names (skip shell brace expansion artifacts)
    return fs.statSync(full).isDirectory() && /^[a-z0-9-]+$/.test(f);
  });

  for (const folder of folders) {
    const entryPoint = path.join(FEATURES_DIR, folder, "index.js");
    if (!fs.existsSync(entryPoint)) {
      console.warn(`[Registry] Skipping "${folder}" — no index.js found`);
      continue;
    }

    try {
      const feature = require(entryPoint);
      validateFeature(feature);

      // Check env override: FEATURE_LANGUAGE_SUPPORT=false disables it
      const envKey = `FEATURE_${feature.id.toUpperCase().replace(/-/g, "_")}`;
      if (process.env[envKey] === "false") {
        feature.enabled = false;
        console.log(`[Registry] Feature DISABLED by env: ${feature.id}`);
      }

      _registry.set(feature.id, feature);
      console.log(
        `[Registry] ✅ Loaded: ${feature.id} v${feature.version} — ${feature.enabled ? "ENABLED" : "DISABLED"}`
      );
    } catch (err) {
      console.error(`[Registry] ❌ Failed to load feature "${folder}": ${err.message}`);
    }
  }

  console.log(`[Registry] ${_registry.size} feature(s) registered.`);
}

/**
 * Validate a feature object has required fields.
 */
function validateFeature(f) {
  const required = ["id", "name", "version", "description", "handler"];
  for (const key of required) {
    if (!f[key]) throw new Error(`Missing required field: "${key}"`);
  }
  if (typeof f.handler !== "function") throw new Error('"handler" must be a function');
}

/**
 * Get a single feature by id. Returns null if not found or disabled.
 */
function getFeature(id) {
  const f = _registry.get(id);
  if (!f || !f.enabled) return null;
  return f;
}

/**
 * Get all enabled features.
 */
function getEnabledFeatures() {
  return [..._registry.values()].filter((f) => f.enabled);
}

/**
 * Get feature summary — used for the /features status route.
 */
function getFeatureSummary() {
  const all = [..._registry.values()];
  return {
    total: all.length,
    enabled: all.filter((f) => f.enabled).length,
    disabled: all.filter((f) => !f.enabled).length,
    features: all.map((f) => ({
      id:          f.id,
      name:        f.name,
      version:     f.version,
      description: f.description,
      enabled:     f.enabled,
    })),
  };
}

/**
 * Run a feature by id with a context object.
 * Returns null if feature not found or disabled.
 */
async function runFeature(id, ctx = {}) {
  const feature = getFeature(id);
  if (!feature) {
    console.warn(`[Registry] Feature "${id}" not found or disabled`);
    return null;
  }

  try {
    if (feature.hooks?.beforeCall) await feature.hooks.beforeCall(ctx);
    const result = await feature.handler(ctx);
    if (feature.hooks?.afterCall) await feature.hooks.afterCall(ctx, result);
    return result;
  } catch (err) {
    console.error(`[Registry] Feature "${id}" error:`, err.message);
    if (feature.hooks?.onError) await feature.hooks.onError(ctx, err);
    return null;
  }
}

module.exports = { loadFeatures, getFeature, getEnabledFeatures, getFeatureSummary, runFeature };
