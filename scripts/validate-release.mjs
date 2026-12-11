import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function validateRelease(tag, { manifest, pkg, versions, packagedManifest }) {
	assert.match(tag, versionPattern, "Use a bare x.y.z release tag with no leading zeros.");
	assert.equal(manifest.id, "pfpdfdian", "The published plugin ID must stay pfpdfdian.");
	assert.equal(manifest.version, tag, "manifest.json version must match the tag.");
	assert.equal(pkg.version, tag, "package.json version must match the tag.");
	assert.ok(typeof manifest.description === "string" && manifest.description.trim(), "manifest.json must contain a nonempty description.");
	assert.equal(pkg.description, manifest.description, "package.json description must match manifest.json.");
	assert.match(manifest.minAppVersion, versionPattern, "minAppVersion must be a bare x.y.z version.");
	assert.equal(versions[tag], manifest.minAppVersion, "versions.json must map this release to minAppVersion.");
	assert.deepEqual(packagedManifest, manifest, "The packaged manifest must match the repository manifest.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
	validateRelease(process.argv[2], {
		manifest: readJson("manifest.json"),
		pkg: readJson("package.json"),
		versions: readJson("versions.json"),
		packagedManifest: readJson("dist/manifest.json"),
	});
}
