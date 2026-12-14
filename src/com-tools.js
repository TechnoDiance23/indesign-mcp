// Pure input helpers and schemas for the COM image, export and style tools.
// They contain no InDesign or file-system access, so they can be unit tested
// on any platform; src/index.js combines them with the COM bridge.
import path from "node:path";
import * as z from "zod/v4";

/**
 * File types InDesign can place through Place (File > Place). SVG import needs
 * InDesign 2020 (15.0) or later; PDF and AI files place their first page or
 * artboard with the current PDF place preferences.
 */
export const PLACEABLE_IMAGE_EXTENSIONS = Object.freeze([
  ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".psd", ".ai", ".eps", ".pdf", ".svg",
]);

export const IMAGE_FIT_OPTIONS = Object.freeze(["proportional_center", "fill_proportional", "none"]);
export const PAGE_IMAGE_FORMATS = Object.freeze(["png", "jpeg"]);
export const JPEG_QUALITIES = Object.freeze(["low", "medium", "high", "maximum"]);
export const MAX_EXPORT_PAGES = 500;
const MAX_PAGE_NUMBER = 9999;

/** Throw unless the image path has an extension InDesign can place. */
export function assertPlaceableImage(filePath) {
  const extension = path.win32.extname(filePath).toLowerCase();
  if (!PLACEABLE_IMAGE_EXTENSIONS.includes(extension)) {
    throw new Error(
      "Unsupported image type '" + (extension || "(none)") + "'. Use one of: " + PLACEABLE_IMAGE_EXTENSIONS.join(" ") + ".",
    );
  }
  return extension;
}

/** Throw unless [top, left, bottom, right] describes a non-empty rectangle. */
export function assertFrameBounds(top, left, bottom, right) {
  if (bottom <= top || right <= left) {
    throw new Error("The frame's bottom must be greater than its top, and its right greater than its left.");
  }
}

/**
 * Parse a 1-based page range such as "all", "3" or "1-3,5".
 * Returns null for "all", otherwise a sorted array of unique page numbers.
 */
export function parsePageRange(value) {
  const text = String(value ?? "").trim();
  if (text.toLowerCase() === "all") return null;
  if (!text) throw new Error('The page range is empty. Use "all" or a range such as "1-3,5".');
  const pages = new Set();
  for (const rawPart of text.split(",")) {
    const part = rawPart.trim();
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
    if (!match) {
      throw new Error('Invalid page range "' + text + '". Use "all" or 1-based page numbers such as "1-3,5".');
    }
    const first = Number(match[1]);
    const last = match[2] === undefined ? first : Number(match[2]);
    if (first < 1 || last < 1) throw new Error("Page numbers in the range start at 1.");
    if (last < first) throw new Error('The range "' + part + '" runs backwards; write the lower page number first.');
    if (last > MAX_PAGE_NUMBER) throw new Error("Page numbers above " + MAX_PAGE_NUMBER + " are not supported.");
    if (last - first + 1 > MAX_EXPORT_PAGES) {
      throw new Error("At most " + MAX_EXPORT_PAGES + " pages can be exported in one call.");
    }
    for (let page = first; page <= last; page++) pages.add(page);
    if (pages.size > MAX_EXPORT_PAGES) {
      throw new Error("At most " + MAX_EXPORT_PAGES + " pages can be exported in one call.");
    }
  }
  return [...pages].sort((a, b) => a - b);
}

/** Throw unless the prefix is usable as the start of a Windows file name. */
export function assertFilePrefix(prefix) {
  if (!/^[^\\/:*?"<>|\x00-\x1f]+$/u.test(prefix)) {
    throw new Error('The file name prefix cannot contain \\ / : * ? " < > | or control characters.');
  }
  if (/^\.+$/u.test(prefix)) throw new Error("The file name prefix cannot consist only of dots.");
  if (/^\s|\s$/u.test(prefix)) throw new Error("The file name prefix cannot start or end with a space.");
  return prefix;
}

/**
 * File name used for one exported page. The same rule is repeated in the
 * generated ExtendScript (see pageImageFileNameScript), so both must change
 * together; a unit test keeps them in step.
 */
export function pageImageFileName(prefix, pageNumber, format) {
  const digits = String(pageNumber);
  const padded = digits.length >= 3 ? digits : ("000" + digits).slice(-3);
  return prefix + "_" + padded + (format === "png" ? ".png" : ".jpg");
}

/** ES3 source of the same naming rule, for the generated InDesign script. */
export const pageImageFileNameScript = [
  "function pageImageFileName(prefix, pageNumber, format) {",
  "  var digits = String(pageNumber);",
  "  var padded = digits.length >= 3 ? digits : ('000' + digits).slice(-3);",
  "  return prefix + '_' + padded + (format === 'png' ? '.png' : '.jpg');",
  "}",
].join("\n");

/**
 * Split a paragraph-style path such as "Headings/Title" into its segments.
 * Style and group names are kept exactly as given (spaces included), but no
 * segment may be empty.
 */
export function parseStylePath(value) {
  const segments = String(value).split("/");
  if (segments.some(segment => segment.length === 0 || segment.trim().length === 0)) {
    throw new Error('The style path has an empty part. Use "Style" or "Group/Style", for example "Headings/Title".');
  }
  if (segments.length > 10) throw new Error("Style groups can be nested at most 9 levels deep in this tool.");
  return segments;
}

const pointSchema = z.number().min(0).max(15552);

export const placeImageInputSchema = z.object({
  path: z.string().trim().min(1).describe("Absolute Windows path of an existing image: " + PLACEABLE_IMAGE_EXTENSIONS.join(" ") + " (SVG needs InDesign 2020 or later)"),
  page_index: z.number().int().min(0).default(0).describe("Zero-based page index"),
  document_index: z.number().int().min(0).optional().describe("Document index from indesign_status; defaults to the active document"),
  top_pt: pointSchema.describe("Top edge in points from the page's top-left corner"),
  left_pt: pointSchema.describe("Left edge in points from the page's top-left corner"),
  bottom_pt: pointSchema.describe("Bottom edge in points from the page's top-left corner"),
  right_pt: pointSchema.describe("Right edge in points from the page's top-left corner"),
  fit: z.enum(IMAGE_FIT_OPTIONS).default("proportional_center")
    .describe("proportional_center fits the whole image and centers it; fill_proportional fills the frame and may crop; none keeps InDesign's placement"),
}).strict();

export const exportPageImagesInputSchema = z.object({
  folder: z.string().trim().min(1).describe("Absolute Windows path of an existing output folder"),
  prefix: z.string().min(1).max(100).describe("File name prefix; files are named <prefix>_001.png, <prefix>_002.png and so on by page position"),
  format: z.enum(PAGE_IMAGE_FORMATS).default("png"),
  pages: z.string().trim().min(1).max(200).default("all").describe('1-based page positions: "all" or a range such as "1-3,5"'),
  resolution_ppi: z.number().int().min(72).max(600).default(150).describe("Export resolution in pixels per inch, 72-600"),
  jpeg_quality: z.enum(JPEG_QUALITIES).optional().describe("JPEG quality; only for format jpeg, defaults to high"),
  document_index: z.number().int().min(0).optional().describe("Document index from indesign_status; defaults to the active document"),
  overwrite: z.boolean().default(false).describe("Allow replacing existing files; without it the call fails if any target exists"),
}).strict();

export const applyParagraphStyleInputSchema = z.object({
  frame_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
    .describe("Text frame id, for example the frameId returned by indesign_add_text_frame"),
  style: z.string().min(1).max(500)
    .describe('Existing paragraph style name, or "Group/Style" for a style inside a style group'),
  clear_overrides: z.boolean().default(false).describe("Also remove local formatting overrides; defaults to keeping them"),
}).strict();

/** Caps for indesign_get_document_info, so a large document cannot flood the client. */
export const DOCUMENT_INFO_LIMITS = Object.freeze({
  textFrames: 200,
  graphics: 200,
  paragraphStyles: 300,
  characterStyles: 300,
  fonts: 100,
  textPreviewChars: 80,
});

const documentIndexSchema = z.number().int().min(0).optional()
  .describe("Document index from indesign_status; defaults to the active document");

export const getDocumentInfoInputSchema = z.object({
  document_index: documentIndexSchema,
}).strict();

// InDesign's Find/Change fields are kept short on purpose; 255 characters is a
// conservative cap that is well inside what the Find/Change dialog accepts.
export const MAX_FIND_REPLACE_LENGTH = 255;

export const findReplaceTextInputSchema = z.object({
  find: z.string().min(1).max(MAX_FIND_REPLACE_LENGTH)
    .describe("Plain text to find (not GREP); 1-255 characters. A line break matches a paragraph break"),
  replace: z.string().max(MAX_FIND_REPLACE_LENGTH).optional()
    .describe("Replacement text, 0-255 characters; required when dry_run is false (an empty string deletes the matches)"),
  case_sensitive: z.boolean().default(false),
  whole_word: z.boolean().default(false),
  include_locked: z.boolean().default(false)
    .describe("Also search locked layers and locked stories; text that InDesign cannot change there is counted but left unchanged"),
  dry_run: z.boolean().default(true).describe("true (default) only counts matches; false replaces them"),
  document_index: documentIndexSchema,
}).strict();

/**
 * Convert plain text to InDesign's text Find/Change syntax, where "^" starts a
 * metacharacter (^p paragraph break, ^t tab, ^^ caret). Carets are escaped so
 * they match literally; line breaks become ^p and tabs ^t. Other control
 * characters are rejected because they have no plain-text meaning.
 */
export function toInDesignFindText(text) {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text)) {
    throw new Error("Find and replace text cannot contain control characters other than tabs and line breaks.");
  }
  return text.replace(/\^/gu, "^^").replace(/\r\n|\r|\n/gu, "^p").replace(/\t/gu, "^t");
}

/**
 * Validate find/replace arguments beyond the schema. Returns the find and
 * replace strings to send to InDesign (replace is null on a dry run).
 */
export function prepareFindReplace(args) {
  if (args.find.length === 0) throw new Error("The find text must not be empty.");
  if (/^[\s ]+$/u.test(args.find) && args.whole_word) {
    throw new Error("whole_word cannot be used when the find text contains only white space.");
  }
  if (!args.dry_run && args.replace === undefined) {
    throw new Error("Pass replace (it may be an empty string to delete the matches) when dry_run is false.");
  }
  return {
    find: toInDesignFindText(args.find),
    replace: args.dry_run ? null : toInDesignFindText(args.replace),
  };
}
