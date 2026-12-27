/**
 * Host half of the AstroNexus Web bundle layer.
 *
 * The Web-only rows live in cordis.patch.yml. This host entry is intentionally
 * inert; the package exists so DSH applies those rows as a bundle layer before
 * the user's profile cordis.patch.yml.
 */
export const name = "astronexus-web-bundle";
export const inject = [];
export function apply() {}
