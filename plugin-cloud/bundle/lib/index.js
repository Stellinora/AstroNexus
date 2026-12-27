/**
 * Host half of the AstroNexus bundle assembly layer.
 *
 * The bundle is now an assembly-only package: its cordis.patch.yml mounts the
 * separate cloud plugins, and its client/theme/UI code lives in the theme and
 * ui packages. This host entry is intentionally inert.
 */
export const name = "astronexus-bundle";
export const inject = [];
export function apply() {}
