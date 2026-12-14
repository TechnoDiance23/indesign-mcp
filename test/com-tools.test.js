// Unit tests for the pure input helpers and schemas behind indesign_place_image,
// indesign_export_page_images and indesign_apply_paragraph_style.
import assert from "node:assert/strict";
import vm from "node:vm";
import { test } from "node:test";
import {
  applyParagraphStyleInputSchema,
  assertFilePrefix,
  assertFrameBounds,
  assertPlaceableImage,
  exportPageImagesInputSchema,
  pageImageFileName,
  pageImageFileNameScript,
  parsePageRange,
  parseStylePath,
  placeImageInputSchema,
  PLACEABLE_IMAGE_EXTENSIONS,
} from "../src/com-tools.js";

test("parsePageRange accepts all, single pages and mixed ranges", () => {
  assert.equal(parsePageRange("all"), null);
  assert.equal(parsePageRange(" ALL "), null);
  assert.deepEqual(parsePageRange("3"), [3]);
  assert.deepEqual(parsePageRange("1-3,5"), [1, 2, 3, 5]);
  assert.deepEqual(parsePageRange(" 5 , 2 - 3 ,2 "), [2, 3, 5]);
  assert.equal(parsePageRange("1-500").length, 500);
});

test("parsePageRange rejects malformed or oversized ranges", () => {
  assert.throws(() => parsePageRange(""), /empty/);
  assert.throws(() => parsePageRange("0"), /start at 1/);
  assert.throws(() => parsePageRange("3-1"), /runs backwards/);
  assert.throws(() => parsePageRange("1,,2"), /Invalid page range/);
  assert.throws(() => parsePageRange("a-b"), /Invalid page range/);
  assert.throws(() => parsePageRange("-2"), /Invalid page range/);
  assert.throws(() => parsePageRange("1.5"), /Invalid page range/);
  assert.throws(() => parsePageRange("10000"), /above 9999/);
  assert.throws(() => parsePageRange("1-501"), /At most 500/);
  assert.throws(() => parsePageRange("1-300,400-700"), /At most 500/);
});

test("file prefixes must be safe Windows file-name starts", () => {
  assert.equal(assertFilePrefix("brochure-v2"), "brochure-v2");
  assert.equal(assertFilePrefix("Broşür 2026"), "Broşür 2026");
  for (const bad of ["a/b", "a\\b", "a:b", "a*b", "a?b", 'a"b', "a<b", "a>b", "a|b", "a\u0001b"]) {
    assert.throws(() => assertFilePrefix(bad), /cannot contain/, bad);
  }
  assert.throws(() => assertFilePrefix(".."), /only of dots/);
  assert.throws(() => assertFilePrefix(" name"), /start or end with a space/);
  assert.throws(() => assertFilePrefix("name "), /start or end with a space/);
});

test("the generated ExtendScript names files exactly like the server", () => {
  const context = {};
  vm.runInNewContext(pageImageFileNameScript, context);
  assert.doesNotMatch(pageImageFileNameScript, /=>|\blet\s|\bconst\s|`/);
  for (const [prefix, page, format] of [["a", 1, "png"], ["b", 42, "jpeg"], ["c", 999, "png"], ["d", 1234, "jpeg"]]) {
    assert.equal(context.pageImageFileName(prefix, page, format), pageImageFileName(prefix, page, format));
  }
  assert.equal(pageImageFileName("p", 7, "png"), "p_007.png");
  assert.equal(pageImageFileName("p", 1234, "jpeg"), "p_1234.jpg");
});

test("style paths split into groups and keep names exactly", () => {
  assert.deepEqual(parseStylePath("Body"), ["Body"]);
  assert.deepEqual(parseStylePath("[Basic Paragraph]"), ["[Basic Paragraph]"]);
  assert.deepEqual(parseStylePath("Headings/Level 1/Title "), ["Headings", "Level 1", "Title "]);
  assert.throws(() => parseStylePath("/Body"), /empty part/);
  assert.throws(() => parseStylePath("Headings//Title"), /empty part/);
  assert.throws(() => parseStylePath("Headings/ "), /empty part/);
  assert.throws(() => parseStylePath("a/b/c/d/e/f/g/h/i/j/k"), /at most 9 levels/);
});

test("only placeable image extensions are accepted, case-insensitively", () => {
  for (const extension of PLACEABLE_IMAGE_EXTENSIONS) {
    assert.equal(assertPlaceableImage("C:\\img\\file" + extension.toUpperCase()), extension);
  }
  assert.throws(() => assertPlaceableImage("C:\\img\\file.txt"), /Unsupported image type '\.txt'/);
  assert.throws(() => assertPlaceableImage("C:\\img\\file"), /Unsupported image type '\(none\)'/);
  assert.throws(() => assertPlaceableImage("C:\\img\\file.indd"), /Unsupported/);
});

test("frame bounds must describe a non-empty rectangle", () => {
  assert.doesNotThrow(() => assertFrameBounds(0, 0, 1, 1));
  assert.throws(() => assertFrameBounds(10, 0, 10, 5), /bottom must be greater/);
  assert.throws(() => assertFrameBounds(0, 10, 5, 2), /right greater/);
});

test("place-image schema applies defaults and rejects bad input", () => {
  const parsed = placeImageInputSchema.parse({ path: " C:\\a.png ", top_pt: 0, left_pt: 0, bottom_pt: 10, right_pt: 10 });
  assert.equal(parsed.path, "C:\\a.png");
  assert.equal(parsed.page_index, 0);
  assert.equal(parsed.fit, "proportional_center");
  assert.equal(parsed.document_index, undefined);
  const base = { path: "C:\\a.png", top_pt: 0, left_pt: 0, bottom_pt: 10, right_pt: 10 };
  assert.equal(placeImageInputSchema.safeParse({ ...base, fit: "stretch" }).success, false);
  assert.equal(placeImageInputSchema.safeParse({ ...base, top_pt: -1 }).success, false);
  assert.equal(placeImageInputSchema.safeParse({ ...base, right_pt: 20000 }).success, false);
  assert.equal(placeImageInputSchema.safeParse({ ...base, page_index: 1.5 }).success, false);
  assert.equal(placeImageInputSchema.safeParse({ ...base, extra: 1 }).success, false);
  assert.equal(placeImageInputSchema.safeParse({ ...base, path: "  " }).success, false);
});

test("export schema applies defaults and enforces limits", () => {
  const parsed = exportPageImagesInputSchema.parse({ folder: "C:\\out", prefix: "x" });
  assert.deepEqual(
    { format: parsed.format, pages: parsed.pages, resolution: parsed.resolution_ppi, overwrite: parsed.overwrite, quality: parsed.jpeg_quality },
    { format: "png", pages: "all", resolution: 150, overwrite: false, quality: undefined },
  );
  const base = { folder: "C:\\out", prefix: "x" };
  for (const bad of [
    { resolution_ppi: 71 }, { resolution_ppi: 601 }, { resolution_ppi: 150.5 }, { format: "gif" },
    { jpeg_quality: "best" }, { prefix: "" }, { prefix: "p".repeat(101) }, { overwrite: "yes" }, { unknown: true },
  ]) {
    assert.equal(exportPageImagesInputSchema.safeParse({ ...base, ...bad }).success, false, JSON.stringify(bad));
  }
  assert.equal(exportPageImagesInputSchema.safeParse({ ...base, resolution_ppi: 72 }).success, true);
  assert.equal(exportPageImagesInputSchema.safeParse({ ...base, resolution_ppi: 600, format: "jpeg", jpeg_quality: "low" }).success, true);
});

test("paragraph-style schema requires a positive frame id and a style", () => {
  const parsed = applyParagraphStyleInputSchema.parse({ frame_id: 12, style: "Body" });
  assert.equal(parsed.clear_overrides, false);
  for (const bad of [{ frame_id: 0, style: "Body" }, { frame_id: -3, style: "Body" }, { frame_id: 1.5, style: "Body" },
    { frame_id: 1, style: "" }, { frame_id: 1, style: "s".repeat(501) }, { frame_id: 1, style: "Body", create: true }, { style: "Body" }]) {
    assert.equal(applyParagraphStyleInputSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});
