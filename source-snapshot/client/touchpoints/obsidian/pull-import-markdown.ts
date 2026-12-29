import {
  getTemplateNestedValue as getNestedValue,
  stringifyTemplatePlaceholderValue,
} from "@/features/obsidian/utils/render-markdown-template";
import { getPreferredTitlePlaceholder } from "./pull-import-default-templates";
import type { PullImportRuleSettings } from "./pull-import-definitions";
import type { ObsidianPullImportRpcItem } from "./pull-import-response";
import { normalizePath } from "./pull-import-values";

const ANNOTATIONS_SECTION_HEADING = "## Annotations";
/** Linux and Android count the bytes of a file name, not its characters. */
const MAX_FILE_NAME_BYTES = 255;

type ImportPathItem = Pick<
  ObsidianPullImportRpcItem,
  "content_id" | "content_type" | "metadata"
>;

function buildImportFilePath(
  item: ImportPathItem,
  rule: PullImportRuleSettings,
  ruleId: string,
  maxNameBytes = Infinity,
): string {
  const title = getImportTitle(item);
  const safeTitle = sanitizeFileNameSegment(title || item.content_type);
  const contentId = sanitizeFileNameSegment(item.content_id).slice(0, 8);
  const nameEnd = ` - ${contentId}-${ruleId}.md`;
  const shownTitle = cutToBytes(safeTitle, maxNameBytes - countBytes(nameEnd));

  return normalizePath(`${rule.targetFolderPath}/${shownTitle}${nameEnd}`);
}

function countBytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** Keeps whole characters, also those of more than one code point. */
function cutToBytes(value: string, maxBytes: number): string {
  if (countBytes(value) <= maxBytes) return value;
  let end = 0;
  let bytes = 0;
  for (const { segment } of new Intl.Segmenter().segment(value)) {
    bytes += countBytes(segment);
    if (bytes > maxBytes) break;
    end += segment.length;
  }
  return value.slice(0, end).trimEnd();
}

/**
 * The path of a new note, and each path that a note of this import can have.
 * Earlier versions did not cut a long title, and before that they cut the rule
 * ID. Rules can share such a short path. Its note then belongs to the first one.
 */
export function getImportFilePaths(params: {
  item: ImportPathItem;
  rule: PullImportRuleSettings;
  rules: PullImportRuleSettings[];
}): { filePath: string; knownFilePaths: string[] } {
  const { item, rule, rules } = params;
  const getOlderPath = (candidate: PullImportRuleSettings) =>
    buildImportFilePath(
      item,
      candidate,
      sanitizeFileNameSegment(candidate.id).slice(0, 8),
    );
  const olderFilePath = getOlderPath(rule);
  const owner = rules.find(
    (candidate) =>
      candidate.contentTypes.includes(item.content_type) &&
      getOlderPath(candidate) === olderFilePath,
  );
  const ruleId = sanitizeFileNameSegment(rule.id);
  const filePath = buildImportFilePath(item, rule, ruleId, MAX_FILE_NAME_BYTES);
  return {
    filePath,
    knownFilePaths: [
      filePath,
      buildImportFilePath(item, rule, ruleId),
      ...(owner?.id === rule.id ? [olderFilePath] : []),
    ],
  };
}

function getHiddenContentIdMarker(contentId: string): string {
  return `<!-- memex-content-id: ${contentId} -->`;
}

export function getHiddenAnnotationIdMarker(
  annotationId: string,
  ruleId: string,
): string {
  return `<!-- memex-annotation-id: ${annotationId}; rule-id: ${ruleId} -->`;
}

export function ensureHiddenContentIdMarker(
  markdown: string,
  contentId: string,
): string {
  const marker = getHiddenContentIdMarker(contentId);
  if (markdown.includes(marker)) {
    return markdown;
  }

  const frontmatterMatch = markdown.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  if (frontmatterMatch == null) {
    return `${marker}\n\n${markdown}`;
  }

  const frontmatter = frontmatterMatch[0].trimEnd();
  const body = markdown.slice(frontmatterMatch[0].length).trimStart();
  return `${frontmatter}\n\n${marker}\n\n${body}`;
}

export function containsContentIdMarker(
  markdown: string,
  contentId: string,
): boolean {
  if (markdown.includes(getHiddenContentIdMarker(contentId))) {
    return true;
  }

  const escapedContentId = escapeRegExp(contentId);
  return new RegExp(
    `^memex_(?:content_)?id:\\s*["']?${escapedContentId}["']?\\s*$`,
    "m",
  ).test(markdown);
}

export function buildAnnotationAppendMarkdown(params: {
  marker: string;
  item: ObsidianPullImportRpcItem;
  rendered: string;
}): string {
  const title = sanitizeMarkdownHeading(getImportTitle(params.item));
  const body = prepareAnnotationBody(params.rendered, params.item.content_id);

  return [
    params.marker,
    `### ${title || "Annotation"}`,
    "",
    body || stringifyTemplatePlaceholderValue(params.item.metadata, "text"),
  ]
    .join("\n")
    .trim();
}

function prepareAnnotationBody(markdown: string, annotationId: string): string {
  const withoutFrontmatter = stripYamlFrontmatter(markdown);
  const withoutContentMarker = withoutFrontmatter.replace(
    getHiddenContentIdMarker(annotationId),
    "",
  );
  const withoutLeadingTitle = withoutContentMarker.replace(
    /^# [^\n]*(?:\r?\n)+/,
    "",
  );

  return demoteMarkdownHeadings(withoutLeadingTitle).trim();
}

function stripYamlFrontmatter(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

function demoteMarkdownHeadings(markdown: string): string {
  return markdown.replace(/^(#{1,5})\s+/gm, "$1# ");
}

export function appendAnnotationMarkdown(params: {
  document: string;
  annotationMarkdown: string;
}): string {
  const documentLines = params.document.split(/\r?\n/);
  const headingIndex = documentLines.findIndex(
    (line) => line.trim() === ANNOTATIONS_SECTION_HEADING,
  );

  if (headingIndex < 0) {
    return `${params.document.trimEnd()}\n\n${ANNOTATIONS_SECTION_HEADING}\n\n${params.annotationMarkdown}\n`;
  }

  let insertIndex = documentLines.length;
  for (let index = headingIndex + 1; index < documentLines.length; index += 1) {
    if (/^#{1,2}\s+/.test(documentLines[index])) {
      insertIndex = index;
      break;
    }
  }

  const before = documentLines.slice(0, insertIndex).join("\n").trimEnd();
  const after = documentLines.slice(insertIndex).join("\n").trimStart();

  if (after.length === 0) {
    return `${before}\n\n${params.annotationMarkdown}\n`;
  }

  return `${before}\n\n${params.annotationMarkdown}\n\n${after}`;
}

function sanitizeMarkdownHeading(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/^#+\s*/, "")
    .trim()
    .slice(0, 90);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getImportTitle(
  item: Pick<ObsidianPullImportRpcItem, "content_type" | "metadata">,
): string {
  const preferredPath = getPreferredTitlePlaceholder(item.content_type);
  const preferred = getNestedValue(item.metadata, preferredPath);
  if (typeof preferred === "string" && preferred.trim()) {
    return preferred.trim();
  }

  for (const path of ["title", "text", "description", "source_title", "url"]) {
    const value = getNestedValue(item.metadata, path);
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }

  return item.content_type;
}

function sanitizeFileNameSegment(value: string): string {
  const sanitized = value
    .replace(/[\\/:*?"<>|#[\]^]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "");

  return (sanitized || "Memex import").slice(0, 90);
}
