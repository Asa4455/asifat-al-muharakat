#!/usr/bin/env node
/**
 * يتحقق من manifest.json قبل ما يتنشر، ويفشل البناء لو فيه حاجة تفتح باب تحديث غلط.
 *
 * السبب: المانيفست ملف مفتوح في ريبو عام، واللي يقدر يكتب فيه يقدر يوجّه تحديث كل
 * اللاعبين. الفحص هنا مش بديل عن التحقق من توقيع الـAPK في التطبيق، لكنه بيمنع
 * الأخطاء الصامتة: مضيف غريب، بصمة مش مطابقة للملف الحقيقي، رقم إصدار بيرجع لورا.
 *
 * الاستخدام:
 *   node scripts/verify-manifest.mjs                  # يقرا manifest.json من الجذر
 *   node scripts/verify-manifest.mjs path/to/manifest.json
 *   node scripts/verify-manifest.mjs --no-network     # تخطي فحص الحجم على الرابط
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

const ALLOWED_HOSTS = new Set([
  "sada-download.ahmedgassar222.workers.dev",
  "github.com",
]);

const errors = [];
const notes = [];

function fail(message) {
  errors.push(message);
}

function isSha256(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value.trim());
}

function checkUrl(label, url) {
  if (typeof url !== "string" || url.trim() === "") {
    fail(`${label}: الرابط فاضي`);
    return null;
  }
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    fail(`${label}: الرابط مش صالح (${url})`);
    return null;
  }
  if (parsed.protocol !== "https:") {
    fail(`${label}: لازم https مش ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    fail(`${label}: فيه بيانات دخول مخفية في الرابط`);
  }
  if (parsed.port && parsed.port !== "443") {
    fail(`${label}: بورت غير معتاد ${parsed.port}`);
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
    fail(`${label}: المضيف ${parsed.hostname} مش في القايمة المسموحة`);
  }
  return parsed;
}

async function main() {
  const args = process.argv.slice(2);
  const noNetwork = args.includes("--no-network");
  const explicit = args.find((a) => !a.startsWith("--"));
  const path = explicit ? resolve(explicit) : join(REPO_ROOT, "manifest.json");

  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    console.error(`تعذّر قراءة ${path}: ${error.message}`);
    process.exit(2);
  }

  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (error) {
    console.error(`المانيفست مش JSON صالح: ${error.message}`);
    process.exit(1);
  }

  const versionCode = Number(manifest.latestVersionCode);
  if (!Number.isInteger(versionCode) || versionCode <= 0) {
    fail("latestVersionCode لازم يكون رقم صحيح أكبر من صفر");
  }
  if (typeof manifest.latestVersionName !== "string" || manifest.latestVersionName.trim() === "") {
    fail("latestVersionName مطلوب");
  }

  const apkUrl = checkUrl("apkUrl", manifest.apkUrl);
  if (!isSha256(manifest.apkSha256)) {
    fail("apkSha256 لازم يكون ٦٤ حرف hex");
  }
  const declaredSize = Number(manifest.apkSizeBytes ?? manifest.apkSize ?? 0);
  if (!Number.isInteger(declaredSize) || declaredSize <= 0) {
    fail("apkSizeBytes لازم يكون رقم صحيح أكبر من صفر");
  }

  for (const asset of Array.isArray(manifest.assets) ? manifest.assets : []) {
    const label = `assets[${asset.id ?? asset.name ?? "?"}]`;
    checkUrl(`${label}.url`, asset.url);
    if (!isSha256(asset.sha256)) fail(`${label}: sha256 مفقود أو غير صالح`);
    const size = Number(asset.size ?? 0);
    if (!Number.isInteger(size) || size <= 0) fail(`${label}: size غير صالح`);
  }

  if (manifest.contentPatchUrl) {
    checkUrl("contentPatchUrl", manifest.contentPatchUrl);
    if (!isSha256(manifest.contentPatchSha256)) {
      fail("contentPatchSha256 مطلوب لما يكون فيه contentPatchUrl");
    }
  }

  if (!noNetwork && apkUrl && isSha256(manifest.apkSha256) && declaredSize > 0) {
    try {
      const head = await fetch(apkUrl, { method: "HEAD", redirect: "follow" });
      if (!head.ok) {
        fail(`apkUrl بيرجّع ${head.status}`);
      } else {
        const length = Number(head.headers.get("content-length") ?? 0);
        if (length > 0 && length !== declaredSize) {
          fail(`حجم الملف على الرابط ${length} والمعلن في المانيفست ${declaredSize}`);
        }
        const published = head.headers.get("x-apk-sha256");
        if (published && published.trim().toLowerCase() !== String(manifest.apkSha256).trim().toLowerCase()) {
          fail(`بصمة الملف على الرابط ${published} تختلف عن المانيفست ${manifest.apkSha256}`);
        }
        if (!published) {
          notes.push("الرابط مابيرجّعش هيدر x-apk-sha256، فالبصمة ماتأكدتش من الخادم");
        }
      }
    } catch (error) {
      fail(`تعذّر الوصول لـapkUrl: ${error.message}`);
    }
  }

  for (const note of notes) console.warn(`ملاحظة: ${note}`);

  if (errors.length) {
    console.error("المانيفست مرفوض:");
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log(
    `المانيفست سليم: ${manifest.latestVersionName} (${versionCode}) · ` +
      `${declaredSize} بايت · ${manifest.apkUrl}`,
  );
}

main().catch((error) => {
  console.error(`فشل غير متوقع: ${error.stack ?? error}`);
  process.exit(2);
});
