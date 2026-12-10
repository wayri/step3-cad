/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/// <reference lib="dom" />

export class WebViewError extends Error {
  readonly code: string;
  readonly status?: number;
  constructor(code: string, message: string, status?: number);
}

export interface ClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof globalThis.fetch;
}

export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface WebViewClient {
  call<Result = unknown>(operation: string, args?: Record<string, unknown>, options?: CallOptions): Promise<Result>;
}

export interface MountOptions {
  baseUrl: string;
  title?: string;
  timeoutMs?: number;
}

export interface SectionOptions {
  enabled: boolean;
  axis?: "x" | "y" | "z";
  fraction?: number;
  flip?: boolean;
}

export interface DrawingView {
  kind: "drawing";
  name: string;
}

export interface ModelView {
  kind: "model";
  name: string;
  components: number;
  triangles: number;
  units: "mm";
  fidelity: "display mesh";
  section: Required<SectionOptions>;
}

export type ViewerDescription = { kind: "empty" } | DrawingView | ModelView;

export interface LiveViewState {
  document: ViewerDescription;
  camera?: { position: number[]; target: number[]; up: number[]; height: number };
  visibleComponents?: number;
  selection?: { part: number; name: string; face: number | null } | null;
}

export interface FaceExtraction {
  units: "mm";
  part: number;
  face: number;
  fidelity: string;
  project: { format: "step3-face-profile"; version: 1; name: string; plane: "XY"; offset: number; loops: [number, number][][] };
  dxf: Blob;
}

export interface PageOptions {
  offset?: number;
  limit?: number;
}

export interface ViewerPage<Item> {
  items: Item[];
  total: number;
  nextOffset: number | null;
}

export interface MountedViewer {
  ready: Promise<void>;
  open(file: File): Promise<DrawingView | ModelView>;
  describe(): Promise<ViewerDescription>;
  state(): Promise<LiveViewState>;
  watch(listener: (state: LiveViewState) => void): Promise<() => Promise<void>>;
  snapshot(maxSide?: number): Promise<{ image: Blob; width: number; height: number; state: LiveViewState }>;
  extractFace(reference: { part: number; face: number }): Promise<FaceExtraction>;
  components(page?: PageOptions): Promise<ViewerPage<{ id: number; name: string; visible: boolean; faces: number }>>;
  faces(reference: PageOptions & { part: number }): Promise<ViewerPage<{ id: number; type: string; planar: boolean }>>;
  select(reference: { part: number; face?: number } | { part: null }): Promise<LiveViewState>;
  fit(): Promise<DrawingView | ModelView>;
  section(options: SectionOptions): Promise<ModelView>;
  destroy(): void;
}

export function createClient(options: ClientOptions): WebViewClient;
export function mountViewer(container: Element, options: MountOptions): MountedViewer;
