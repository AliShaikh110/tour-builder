import type { Spin } from "./types";

function attribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** The visitor page of a spin. */
export function spinLink(origin: string, spinId: string): string {
  return new URL(`/spins/${encodeURIComponent(spinId)}`, origin).href;
}

/** The bare viewer, for <iframe> embeds. */
export function spinEmbedLink(origin: string, spinId: string): string {
  return new URL(`/spins/${encodeURIComponent(spinId)}/embed`, origin).href;
}

export type EmbedSize = { kind: "responsive" } | { kind: "fixed"; height: number };

/**
 * An <iframe> for another site or a shop's product page. "responsive" keeps the frames' shape at
 * any width (a wrapper with aspect-ratio); "fixed" is full width at a set height.
 */
export function spinEmbedCode(origin: string, spin: Pick<Spin, "id" | "title" | "width" | "height">, size: EmbedSize): string {
  const src = attribute(spinEmbedLink(origin, spin.id));
  const title = attribute(spin.title);
  const allow = `allow="fullscreen" allowfullscreen loading="lazy"`;
  if (size.kind === "fixed") {
    return `<iframe src="${src}" title="${title}" width="100%" height="${size.height}" style="border:0;display:block" ${allow}></iframe>`;
  }
  const ratio = spin.width && spin.height ? `${spin.width} / ${spin.height}` : "4 / 3";
  return (
    `<div style="position:relative;width:100%;aspect-ratio:${ratio}">` +
    `<iframe src="${src}" title="${title}" style="position:absolute;inset:0;width:100%;height:100%;border:0" ${allow}></iframe>` +
    `</div>`
  );
}
