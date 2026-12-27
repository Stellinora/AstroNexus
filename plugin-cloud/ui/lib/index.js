/**
 * Host half of the AstroNexus UI plugin.
 *
 * The client half registers the permissions panel, device management, task board
 * and session-delete menu. This host entry is intentionally inert: the plugin
 * only needs to be installed in the Web profile so its dsh.client module loads.
 */
export const name = "astronexus-ui";
export const inject = [];
export function apply() {}
