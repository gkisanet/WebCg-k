import {
  cssFamily,
  fontFile,
  type SpecimenFamily,
  setManagedFontFamily,
} from "./font-library-data";

type FaceEntry = {
  status: "loading" | "ready" | "error";
  promise: Promise<void>;
};
const faces = new Map<string, FaceEntry>();
const managed = new Map<string, Map<symbol, () => Promise<ArrayBuffer>>>();
const managedFaces = new Map<string, FontFace>();
export function registerManagedFont(
  family: SpecimenFamily,
  load: () => Promise<ArrayBuffer>,
) {
  const token = Symbol();
  const entries = managed.get(family.id) ?? new Map();
  entries.set(token, load);
  managed.set(family.id, entries);
  setManagedFontFamily(family, family.id);
  const key = fontFile(family, family.weights[0] ?? 400);
  if (faces.get(key)?.status === "error") faces.delete(key);
  notify();
  return () => {
    entries.delete(token);
    if (entries.size) return;
    managed.delete(family.id);
    setManagedFontFamily(null, family.id);
    faces.delete(key);
    const face = managedFaces.get(family.id);
    if (face) document.fonts.delete(face);
    managedFaces.delete(family.id);
    notify();
  };
}
const listeners = new Set<() => void>();
let revision = 0;
const notify = () => {
  revision++;
  for (const fn of listeners) fn();
};
export const fontRevision = () => revision;
export const subscribeFonts = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const fontStatus = (family: SpecimenFamily, weight: number) =>
  faces.get(fontFile(family, weight))?.status ?? "loading";

/** The library specimens and graphic renderer load the same local faces, including retries. */
export function loadFontFace(
  family: SpecimenFamily,
  weight: number,
): Promise<void> {
  const key = fontFile(family, weight);
  const cached = faces.get(key);
  if (cached) return cached.promise;
  let timeout: ReturnType<typeof setTimeout>;
  const entries = managed.get(family.id);
  const load = entries ? [...entries.values()].at(-1) : null;
  const pending = (load ? load() : Promise.resolve(`url("${key}")`)).then(
    (source) =>
      new FontFace(cssFamily(family), source, {
        weight: String(weight),
        style: family.id.endsWith("-italic") ? "italic" : "normal",
      }).load(),
  );
  const entry: FaceEntry = { status: "loading", promise: Promise.resolve() };
  entry.promise = Promise.race([
    pending,
    new Promise<never>((_, reject) => {
      timeout = setTimeout(
        () => reject(new Error("서체 로딩 시간 초과")),
        10_000,
      );
    }),
  ])
    .then((face) => {
      if (entries && managed.get(family.id) !== entries)
        throw new Error("서체 접근이 종료되었습니다.");
      document.fonts.add(face);
      if (entries) managedFaces.set(family.id, face);
      entry.status = "ready";
      notify();
    })
    .catch((error) => {
      entry.status = "error";
      notify();
      throw error;
    })
    .finally(() => clearTimeout(timeout));
  faces.set(key, entry);
  return entry.promise;
}
export function retryFontFace(family: SpecimenFamily, weight: number) {
  const key = fontFile(family, weight);
  if (faces.get(key)?.status === "error") faces.delete(key);
  const promise = loadFontFace(family, weight);
  notify();
  return promise;
}
