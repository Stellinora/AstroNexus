/**
 * Host half of the AstroNexus worker bundle layer.
 *
 * The worker-only rows live in cordis.patch.yml. This host entry is intentionally
 * inert; the package exists so DSH applies those rows as a bundle layer before
 * the user's profile cordis.patch.yml.
 */
export const name = "astronexus-worker-bundle";
export const inject = [];
export function apply() {}
