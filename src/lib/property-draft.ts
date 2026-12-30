// Allow only non-contact editor fields, never upload contents or private address.
const draftFields = ["title", "description", "neighborhood", "type", "area", "rooms", "floor", "year", "sale", "rent"];
const validity = 60 * 60 * 1000;

export function propertyDraft(form: FormData, now = Date.now()) {
  const values: Record<string, string> = {};
  for (const name of draftFields) {
    const value = form.get(name);
    if (typeof value === "string") values[name] = value;
  }
  return { expiresAt: now + validity, values };
}

export function restorePropertyDraft(raw: string | null, now = Date.now()) {
  try {
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (!Number.isFinite(draft?.expiresAt) || draft.expiresAt <= now || draft.expiresAt > now + validity || !draft.values) return null;
    const fields: Record<string, string> = {};
    for (const name of draftFields) {
      if (typeof draft.values[name] === "string") fields[name] = draft.values[name];
    }
    return Object.keys(fields).length ? fields : null;
  } catch {
    return null;
  }
}

export function photoIssue(file: Pick<File, "type" | "size">, images: string) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    return {
      ro: "Alege o fotografie JPG, PNG sau WebP. Pentru HEIC, exportă mai întâi o copie JPEG.",
      en: "Choose JPG, PNG or WebP. For HEIC, export a JPEG copy first.",
    };
  }
  if (file.size === 0 || file.size > 3_000_000) {
    return {
      ro: "Imagine goală sau prea mare. Alege o copie de cel mult 3 MB.",
      en: "Empty or oversized photo. Choose a copy up to 3 MB.",
    };
  }
  if (images.split("\n").filter((line) => line.trim()).length >= 12) {
    return { ro: "Poți adăuga cel mult 12 fotografii.", en: "You can add up to 12 photos." };
  }
  return null;
}


/** Remove drafts on account switch and sign-out, and purge stale copies on return. */
export function cleanPropertyDrafts(ownerId?: string) {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith("lr:property:")) continue;
      if (!ownerId || !key.startsWith("lr:property:" + ownerId + ":") ||
          !restorePropertyDraft(sessionStorage.getItem(key))) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {
    // This optional storage can be disabled or revoked at any time.
  }
}
