import {
  bundleDraftResultSchema,
  bundlePublishedResultSchema,
  bundleResultSchema,
  canonicalJson,
  designDefaultResultSchema,
  designPublishedResultSchema,
  designResultSchema,
  graphicBundleDraftSchema,
  graphicBundleSchema,
  htmlPublicationSchema,
  type ProgramDesignRelease,
  programDesignReleaseSchema,
  programDesignVersionSchema,
} from "@webcg/contracts";
export function checkedDesignVersion<T>(
  value: T,
  programId: string,
  id?: string,
  revision?: number,
): T {
  const p = programDesignVersionSchema.safeParse(value);
  if (
    !p.success ||
    p.data.programId !== programId ||
    (id !== undefined && p.data.id !== id) ||
    (revision !== undefined && p.data.revision !== revision)
  )
    throw Error("design_version_integrity");
  return value;
}
export function checkedDesignRelease<T>(
  value: T,
  programId: string,
  id: string,
  revision: number,
): T & ProgramDesignRelease {
  const p = programDesignReleaseSchema.safeParse(value);
  if (
    !p.success ||
    p.data.programId !== programId ||
    p.data.id !== id ||
    p.data.revision !== revision
  )
    throw Error("design_release_integrity");
  return value as T & ProgramDesignRelease;
}
export function checkDesignOperation(
  value: unknown,
  action: string,
  target: string,
  revision: number,
  programId?: string,
) {
  if (!target || !Number.isSafeInteger(revision) || revision < 1)
    throw Error("design_audit_integrity");
  if (action === "program.design.default") {
    const p = designDefaultResultSchema.safeParse(value);
    if (
      !p.success ||
      p.data.programRevision !== revision ||
      (programId !== undefined && target !== programId)
    )
      throw Error("design_default_integrity");
    return;
  }
  const parsed = designResultSchema.safeParse(value);
  if (action !== "program.design.publish") {
    if (!parsed.success) throw Error("design_result_integrity");
    checkedDesignVersion(
      parsed.data.design,
      programId ?? parsed.data.design.programId,
      target,
      revision,
    );
    return;
  }
  const p = designPublishedResultSchema.safeParse(value);
  if (!p.success) throw Error("design_publish_integrity");
  checkedDesignVersion(
    p.data.design,
    programId ?? p.data.design.programId,
    target,
    revision,
  );
  checkedDesignRelease(
    p.data.release,
    p.data.design.programId,
    target,
    p.data.design.publishedRevision ?? 0,
  );
  if (
    canonicalJson(p.data.release.mappings) !==
    canonicalJson(p.data.design.mappings)
  )
    throw Error("design_publish_mappings_integrity");
}
export function checkedBundle(
  value: unknown,
  workspaceId: string,
  id: string,
  revision: number,
) {
  const p = graphicBundleSchema.safeParse(value);
  if (
    !p.success ||
    p.data.workspaceId !== workspaceId ||
    p.data.id !== id ||
    p.data.revision !== revision
  )
    throw Error("bundle_release_integrity");
  return p.data;
}
export function checkedBundleDraft(
  value: unknown,
  workspaceId: string,
  id: string,
  revision: number,
) {
  const p = graphicBundleDraftSchema.safeParse(value);
  if (
    !p.success ||
    p.data.workspaceId !== workspaceId ||
    p.data.id !== id ||
    p.data.revision !== revision
  )
    throw Error("bundle_draft_integrity");
  return p.data;
}
export function checkBundleOperation(
  value: unknown,
  action: string,
  workspaceId: string,
  id: string,
  revision: number,
) {
  if (!id || !Number.isSafeInteger(revision) || revision < 1)
    throw Error("bundle_audit_integrity");
  if (action === "bundle.draft.open" || action === "bundle.draft.save") {
    const p = bundleDraftResultSchema.safeParse(value);
    if (!p.success) throw Error("bundle_draft_result_integrity");
    checkedBundleDraft(p.data.draft, workspaceId, id, revision);
    return;
  }
  if (action === "bundle.publish") {
    const p = bundleResultSchema.safeParse(value);
    if (!p.success) throw Error("bundle_result_integrity");
    checkedBundle(p.data.bundle, workspaceId, id, revision);
    return;
  }
  const p = bundlePublishedResultSchema.safeParse(value);
  if (!p.success) throw Error("bundle_publish_result_integrity");
  checkedBundle(p.data.bundle, workspaceId, id, revision);
  checkedBundleDraft(p.data.draft, workspaceId, id, p.data.draft.revision);
  if (p.data.draft.sourceRevision !== revision)
    throw Error("bundle_publish_source_integrity");
  const {
    createdAt: _createdAt,
    revision: _releaseRevision,
    ...release
  } = p.data.bundle;
  const {
    updatedAt: _updatedAt,
    revision: _draftRevision,
    sourceRevision: _sourceRevision,
    ...draft
  } = p.data.draft;
  if (canonicalJson(release) !== canonicalJson(draft))
    throw Error("bundle_publish_content_integrity");
}

export function checkedDesignHtmlPublication(
  value: unknown,
  workspaceId: string,
  id: string,
  revision: number,
) {
  const p = htmlPublicationSchema.safeParse(value);
  if (
    !p.success ||
    p.data.workspaceId !== workspaceId ||
    p.data.id !== id ||
    p.data.revision !== revision
  )
    throw Error("design_html_publication_integrity");
  return p.data;
}
