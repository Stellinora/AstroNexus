window.__ModuleLoader__.load({
	id: "@astronexus/dsh-plugin-ui",
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		const { jsx } = require("react/jsx-runtime");
		const { useCallback, useEffect, useRef, useState } = require("react");

		let permissionNotificationTitle = "AstroNexus 审批";
		let workspaceSessionService = null;

		function loadPermissionNotificationTitle() {
			if (typeof fetch !== "function") return;
			fetch("/_astronexus/brand", { cache: "no-store", credentials: "same-origin" })
				.then((response) => (response.ok ? response.json() : null))
				.then((value) => {
					if (!value || typeof value !== "object" || Array.isArray(value)) return;
					const title = typeof value.notificationTitle === "string" && value.notificationTitle.trim() !== ""
						? value.notificationTitle.trim()
						: typeof value.name === "string" && value.name.trim() !== ""
							? value.name.trim() + " 审批"
							: "";
					if (title !== "") permissionNotificationTitle = title;
				})
				.catch(() => {});
		}

		const permissionsCss = `
.astronexus-perm-root {
  box-sizing: border-box;
  flex: 0 1 auto;
  min-width: 0;
  width: calc(100vw - 2 * var(--dsh-composer-side-clearance, 16px) - 4 * var(--dsh-composer-dock-inset, 8px));
  max-width: min(calc(var(--dsh-composer-card-max-width, 912px) - 4 * var(--dsh-composer-dock-inset, 8px)), 100%);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}

.astronexus-perm-root--panel {
  width: 100%;
  max-width: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
}

.astronexus-perm-root--panel .astronexus-perm-card {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l1);
}

.astronexus-perm-root--panel .astronexus-perm-heading {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.astronexus-perm-root--panel .astronexus-perm-list {
  gap: 6px;
}

.astronexus-session-title-button {
  background: transparent;
  border: 0;
  padding: 1px 4px;
  margin: -1px -4px;
  font: inherit;
  color: inherit;
  cursor: text;
  text-align: left;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-radius: 4px;
  transition: background-color 120ms ease;
}

.astronexus-session-title-button:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.astronexus-session-title-button:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}

.astronexus-session-title-input {
  font: inherit;
  color: inherit;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-state-business-primary);
  border-radius: 6px;
  padding: 2px 6px;
  min-width: 140px;
  max-width: 360px;
  outline: none;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent);
}

.astronexus-session-title-error {
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
}

.astronexus-perm-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.astronexus-perm-notify {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.astronexus-perm-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-width: 0;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.astronexus-perm-count {
  font-size: 12px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 0 2px 0 0;
  list-style: none;
  overscroll-behavior: contain;
}

.astronexus-perm-list--pending {
  max-height: min(42vh, 320px);
  overflow-y: auto;
}

.astronexus-perm-list--grants {
  max-height: min(30vh, 220px);
  overflow-y: auto;
}

.astronexus-perm-list--history {
  max-height: min(36vh, 280px);
  overflow-y: auto;
}

.astronexus-perm-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-perm-card-head,
.astronexus-perm-grant-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-perm-card-title {
  min-width: 0;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}

.astronexus-perm-chip,
.astronexus-perm-state {
  display: inline-flex;
  align-items: center;
  flex: none;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}

.astronexus-perm-state--active {
  color: var(--dsw-alias-state-success-primary);
}

.astronexus-perm-state--consumed {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-state--revoked {
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-perm-state--expired {
  color: var(--dsw-alias-label-caption);
}

.astronexus-perm-state--answered,
.astronexus-perm-state--delivered,
.astronexus-perm-state--granted {
  color: var(--dsw-alias-state-success-primary);
}

.astronexus-perm-state--denied {
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-perm-state--cancelled,
.astronexus-perm-state--canceled {
  color: var(--dsw-alias-label-caption);
}

.astronexus-perm-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  min-width: 0;
  margin: 0;
}

.astronexus-perm-meta-item {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}

.astronexus-perm-meta-key {
  flex: none;
  color: var(--dsw-alias-label-caption);
  font-size: 12px;
}

.astronexus-perm-meta-value {
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.astronexus-perm-intent {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-perm-intent-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
}

.astronexus-perm-intent-key {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.astronexus-perm-intent-value {
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.astronexus-perm-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-perm-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}

.astronexus-perm-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.astronexus-perm-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}

.astronexus-perm-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.astronexus-perm-btn--primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}

.astronexus-perm-btn--primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.astronexus-perm-btn--primary:active:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.astronexus-perm-btn:focus-visible,
.astronexus-perm-toggle:focus-visible,
.astronexus-perm-input:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}

.astronexus-perm-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-perm-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-perm-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-perm-input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  outline: none;
}

.astronexus-perm-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.astronexus-perm-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.astronexus-perm-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.astronexus-perm-toggle {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}

.astronexus-perm-toggle:hover {
  color: var(--dsw-alias-label-primary);
}

.astronexus-perm-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-grant {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
}
`;

		const devicesCss = `
.astronexus-device-root {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
  min-width: 0;
  padding: 8px 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}

.astronexus-device-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-width: 0;
}

.astronexus-device-heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-device-title {
  margin: 0;
  font-size: 18px;
  line-height: 28px;
  font-weight: 500;
}

.astronexus-device-subtitle {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.astronexus-device-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-device-panel-title {
  margin: 0;
  font-size: 13px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.astronexus-device-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.astronexus-device-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-device-card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-device-name {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.astronexus-device-chip {
  display: inline-flex;
  align-items: center;
  flex: none;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}

.astronexus-device-chip--active,
.astronexus-device-chip--online {
  color: var(--dsw-alias-state-success-primary);
}

.astronexus-device-chip--revoked {
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-device-chip--offline {
  color: var(--dsw-alias-label-caption);
}

.astronexus-device-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  min-width: 0;
  margin: 0;
}

.astronexus-device-meta-item {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}

.astronexus-device-meta-key {
  flex: none;
  color: var(--dsw-alias-label-caption);
  font-size: 12px;
}

.astronexus-device-meta-value {
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.astronexus-device-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-device-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}

.astronexus-device-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.astronexus-device-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}

.astronexus-device-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.astronexus-device-btn--primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}

.astronexus-device-btn--primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.astronexus-device-btn--danger {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-device-btn:focus-visible,
.astronexus-device-input:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}

.astronexus-device-input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  outline: none;
}

.astronexus-device-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.astronexus-device-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-device-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-device-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-device-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.astronexus-device-row > .astronexus-device-input {
  flex: 1 1 180px;
  width: auto;
}

.astronexus-device-check {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-device-check input {
  flex: none;
  margin: 2px 0 0;
}

.astronexus-device-advanced {
  min-width: 0;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-device-advanced summary {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  cursor: pointer;
}

.astronexus-device-advanced-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
}

.astronexus-device-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.astronexus-device-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.astronexus-device-code-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-device-code {
  display: block;
  min-width: 0;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  line-height: 20px;
  letter-spacing: 0.02em;
  overflow-wrap: anywhere;
  user-select: all;
}

.astronexus-device-empty {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 14px;
  border: 0.5px dashed var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-device-empty p {
  margin: 0;
}

.astronexus-device-confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-device-confirm-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
}
`;

		const tasksCss = `
.astronexus-task-root {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
  min-width: 0;
  padding: 8px 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}

.astronexus-task-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-width: 0;
}

.astronexus-task-heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-task-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}

.astronexus-task-subtitle {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-task-error {
  margin: 0;
  color: var(--dsw-alias-label-danger);
  font-size: 12px;
}

.astronexus-task-hint {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-task-empty {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 14px;
  border: 0.5px dashed var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-task-empty p {
  margin: 0;
}

.astronexus-task-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.astronexus-task-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-task-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.astronexus-task-objective {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.astronexus-task-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-task-meta-item {
  display: inline-flex;
  gap: 4px;
  min-width: 0;
}

.astronexus-task-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}

.astronexus-task-chip--pending,
.astronexus-task-chip--running {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-3);
}

.astronexus-task-chip--done {
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-task-chip--failed {
  color: var(--dsw-alias-label-danger);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-task-chip--cancelled,
.astronexus-task-chip--canceled {
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-task-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}

.astronexus-task-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-task-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.astronexus-task-btn--danger {
  border-color: var(--dsw-alias-label-danger);
  color: var(--dsw-alias-label-danger);
}
`;

		const workspaceCss = `
.astronexus-ws-root {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
  min-width: 0;
  padding: 8px 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}

.astronexus-ws-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-ws-title {
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 600;
}

.astronexus-ws-subtitle {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-body {
  display: grid;
  grid-template-columns: minmax(132px, 180px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
  min-width: 0;
}

.astronexus-ws-nav {
  position: sticky;
  top: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-ws-nav-item {
  appearance: none;
  padding: 7px 9px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.astronexus-ws-nav-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.astronexus-ws-nav-item[aria-current="page"] {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}

.astronexus-ws-content,
.astronexus-ws-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.astronexus-ws-toolbar {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-width: 0;
}

.astronexus-ws-field {
  display: flex;
  flex: 1 1 180px;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-ws-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-select,
.astronexus-ws-input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 30px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  outline: none;
}

.astronexus-ws-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-ws-select:focus,
.astronexus-ws-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.astronexus-ws-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 30px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}

.astronexus-ws-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-ws-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.astronexus-ws-btn--primary {
  border-color: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
}

.astronexus-ws-btn--danger {
  border-color: var(--dsw-alias-label-danger);
  color: var(--dsw-alias-label-danger);
}

.astronexus-ws-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}

.astronexus-ws-empty {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px;
  border: 0.5px dashed var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-empty p {
  margin: 0;
}

.astronexus-ws-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.astronexus-ws-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-base);
}

.astronexus-ws-card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-ws-card-title {
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  overflow-wrap: anywhere;
}

.astronexus-ws-chip {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
}

.astronexus-ws-chip--danger {
  color: var(--dsw-alias-label-danger);
}

.astronexus-ws-meta {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 4px 12px;
  min-width: 0;
  margin: 0;
}

.astronexus-ws-meta-item {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-meta-key {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-ws-meta-value {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}

.astronexus-ws-transcript {
  max-height: 160px;
  margin: 0;
  padding: 8px;
  overflow: auto;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 16px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.astronexus-ws-tombstone {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 0.5px solid var(--dsw-alias-label-danger);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-ws-confirm-text {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-actions,
.astronexus-ws-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

@media (max-width: 720px) {
  .astronexus-ws-body {
    grid-template-columns: minmax(0, 1fr);
  }

  .astronexus-ws-nav {
    position: static;
    flex-direction: row;
    overflow-x: auto;
  }
}
`;

		const PERMISSION_KIND_LABELS = { permanent: "永久", single: "单次", paragraph: "段落" };
		const PERMISSION_STATE_LABELS = { active: "生效", consumed: "已使用", revoked: "已撤销", expired: "已过期" };
		const PERMISSION_REQUEST_STATUS_LABELS = {
			pending: "待审批",
			answered: "已答复",
			delivered: "已送达",
			granted: "已批准",
			denied: "已拒绝",
			expired: "已过期",
			cancelled: "已取消",
			canceled: "已取消",
		};
		const PERMISSION_DECISION_LABELS = { grant: "批准", deny: "拒绝" };
		const PERMISSION_INTENT_FIELDS = [
			["what", "要做什么"],
			["why", "为什么"],
			["how", "怎么做"],
			["risk", "风险"],
			["fallback", "失败回退"],
		];
		const PERMISSION_POLL_MS = 2000;
		const PERMISSION_API = "/_astronexus/permissions";
		const PERMISSION_HISTORY_LIMIT = 20;
		const PERMISSION_HISTORY_FETCH_LIMIT = 50;
		const PERMISSION_NOTIFICATION_INTENT_MAX = 80;
		const PERMISSION_MAX_SERIALIZED_LENGTH = 4000;
		const PERMISSION_MAX_SERIALIZED_ITEMS = 200;
		const PERMISSION_MAX_SERIALIZED_DEPTH = 8;
		const DEVICE_API = "/_astronexus/devices";
		const DEVICE_LABEL_MAX = 120;
		const DEVICE_KIND_LABELS = { dsh: "DSH（当前 runner）", device: "旧 device 身份（兼容）" };
		const DEVICE_STATUS_LABELS = { active: "生效", revoked: "已吊销" };
		const DEVICE_SOURCE_LABELS = { paired: "配对", static: "静态导入" };
		const DEVICE_HEALTH_LABELS = { idle: "空闲", busy: "忙碌" };
		const DEVICE_ENABLEMENT_LABELS = { enabled: "已启用", disabled: "已禁用", unconfigured: "未配置" };
		const TASK_API = "/_astronexus/tasks";
		const TASK_OBJECTIVE_MAX = 120;
		const TASK_STATUS_LABELS = {
			pending: "待处理",
			running: "运行中",
			done: "已完成",
			failed: "失败",
			cancelled: "已取消",
			canceled: "已取消",
			unknown: "未知",
		};
		const WORKSPACE_MEMORY_API = "/_astronexus/memory";
		const WORKSPACE_PERMISSIONS_API = "/_astronexus/permissions";
		const WORKSPACE_EPISODE_PAGE = 50;
		const WORKSPACE_USAGE_LIMIT = 100;
		const WORKSPACE_USAGE_POLL_MS = 5000;
		const WORKSPACE_FORGET_REASON_MAX = 500;
		const WORKSPACE_USAGE_SOURCE_LABELS = {
			authorize: "授权校验",
			wait: "等待领取",
			backfill: "补录",
		};
		const WORKSPACE_EPISODE_SOURCE_LABELS = {
			human: "人工",
			goal: "目标",
			schedule: "计划",
			system: "系统",
			"tool-result": "工具结果",
			unknown: "未知",
		};
		const WORKSPACE_EPISODE_VISIBILITY_LABELS = {
			private: "私有",
			project: "项目",
			global: "全局",
		};
		const WORKSPACE_EPISODE_LIFECYCLE_LABELS = {
			active: "生效",
			soft_deleted: "已遗忘",
		};

		function permissionTruncate(text) {
			if (text.length <= PERMISSION_MAX_SERIALIZED_LENGTH) return text;
			let end = PERMISSION_MAX_SERIALIZED_LENGTH;
			const last = text.charCodeAt(end - 1);
			if (last >= 0xd800 && last <= 0xdbff) end -= 1;
			return text.slice(0, end) + "…（已截断）";
		}

		// scope/intent 可以是对象或数组；只在内存中做可读序列化，结果始终作为 React 文本显示。
		function permissionSerializeObject(value) {
			const ancestors = new WeakSet();
			let remaining = PERMISSION_MAX_SERIALIZED_ITEMS;
			let truncated = false;

			function walk(item, depth) {
				if (item === null) return "null";
				const type = typeof item;
				if (type === "string") return JSON.stringify(item);
				if (type === "number") return Number.isFinite(item) ? String(item) : JSON.stringify(String(item));
				if (type === "boolean") return item ? "true" : "false";
				if (type === "bigint") return JSON.stringify(String(item));
				if (type === "undefined") return "[未定义]";
				if (type === "function") return "[函数]";
				if (type === "symbol") return JSON.stringify(String(item));
				if (type !== "object") return JSON.stringify("[无法显示]");
				if (depth >= PERMISSION_MAX_SERIALIZED_DEPTH) {
					truncated = true;
					return "[嵌套过深]";
				}
				if (ancestors.has(item)) return "[循环引用]";
				ancestors.add(item);
				try {
					if (Array.isArray(item)) {
						const output = [];
						for (let index = 0; index < item.length; index += 1) {
							if (remaining <= 0) {
								truncated = true;
								output.push("…");
								break;
							}
							remaining -= 1;
							output.push(walk(item[index], depth + 1));
						}
						return "[" + output.join(", ") + "]";
					}
					const output = [];
					const keys = Object.keys(item);
					for (let index = 0; index < keys.length; index += 1) {
						if (remaining <= 0) {
							truncated = true;
							output.push("…");
							break;
						}
						remaining -= 1;
						const key = keys[index];
						let child;
						try {
							child = item[key];
						} catch (error) {
							child = "[无法读取]";
						}
						output.push(JSON.stringify(key) + ": " + walk(child, depth + 1));
					}
					return "{" + output.join(", ") + "}";
				} finally {
					ancestors.delete(item);
				}
			}

			let text;
			try {
				text = walk(value, 0);
			} catch (error) {
				return "[无法显示对象]";
			}
			if (truncated) text += "…（内容已截断）";
			return text;
		}

		function permissionText(value) {
			if (typeof value === "string") return value;
			if (typeof value === "number") return String(value);
			if (typeof value === "boolean") return value ? "true" : "false";
			if (value === null || value === undefined) return "";
			if (typeof value === "bigint") return String(value);
			if (typeof value === "symbol") return String(value);
			if (typeof value === "function") return "[函数]";
			if (typeof value === "object") return permissionTruncate(permissionSerializeObject(value));
			return "[无法显示]";
		}

		function permissionObject(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
		}

		function permissionObjects(value) {
			return Array.isArray(value) ? value.filter((item) => item !== null && typeof item === "object") : [];
		}

		// SSE 推送快照的纯解析：字段缺失或整体非对象时返回 null，组件保留上一次状态。
		function permissionStreamSnapshot(value) {
			if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
			return {
				pending: permissionObjects(value.pending),
				grants: permissionObjects(value.grants),
				requests: permissionObjects(value.requests),
			};
		}

		// 浏览器通知的纯逻辑：不直接触碰 window，方便单测覆盖去重、权限与内容生成。
		function permissionNotificationPermission(notification) {
			if (notification === null || notification === undefined) return "unsupported";
			if (typeof notification !== "function" && typeof notification !== "object") return "unsupported";
			const permission = notification.permission;
			if (permission === "granted" || permission === "denied" || permission === "default") return permission;
			return "unsupported";
		}

		function permissionNotificationDecision(notification) {
			const permission = permissionNotificationPermission(notification);
			if (permission === "granted") return "notify";
			if (permission === "default") return "request";
			return "skip";
		}

		// 按 requestId 记录已经处理过的 pending；返回的新集合不修改传入的集合。
		function permissionNewPending(seenIds, pendingRequests) {
			const seen = new Set();
			if (seenIds instanceof Set || Array.isArray(seenIds)) {
				for (const id of seenIds) {
					if (typeof id === "string" && id !== "") seen.add(id);
				}
			}
			const fresh = [];
			for (const request of permissionObjects(pendingRequests)) {
				const requestId = permissionText(request.requestId).trim();
				if (requestId === "" || seen.has(requestId)) continue;
				seen.add(requestId);
				fresh.push(request);
			}
			return { fresh, seen };
		}

		function permissionNotificationSnippet(value, max) {
			const text = permissionText(value).trim().replace(/\s+/g, " ");
			const chars = Array.from(text);
			if (chars.length <= max) return text;
			return chars.slice(0, max).join("") + "…";
		}

		function permissionNotificationContent(request) {
			const value = permissionObject(request);
			const device = permissionNotificationSnippet(value.deviceId, 40) || "未知设备";
			const capability = permissionNotificationSnippet(value.capability, 60) || "未知能力";
			const intent = permissionObject(value.intent);
			const what = permissionNotificationSnippet(intent.what, PERMISSION_NOTIFICATION_INTENT_MAX);
			const body = what === ""
				? "设备 " + device + " 申请 " + capability
				: "设备 " + device + " 申请 " + capability + "：" + what;
			return {
				title: permissionNotificationTitle,
				body,
			};
		}

		function permissionNotificationPlan(input) {
			const value = permissionObject(input);
			const tracked = permissionNewPending(value.seen, value.pending);
			const decision = permissionNotificationDecision(value.notification);
			const notifications = decision === "notify"
				? tracked.fresh.map((request) => ({
					requestId: permissionText(request.requestId),
					...permissionNotificationContent(request),
				}))
				: [];
			return { seen: tracked.seen, notifications, decision };
		}

		function permissionBrowserNotification() {
			return typeof window !== "undefined" ? window.Notification : undefined;
		}

		function showPermissionNotification(item) {
			const NotificationCtor = permissionBrowserNotification();
			if (typeof NotificationCtor !== "function") return;
			let shown = null;
			try {
				shown = new NotificationCtor(item.title, { body: item.body });
			} catch (error) {
				// 某些移动端浏览器要求经 ServiceWorker 创建通知，静默跳过。
				return;
			}
			if (shown && typeof shown === "object") {
				shown.onclick = () => {
					try {
						if (typeof window.focus === "function") window.focus();
					} catch (error) {
						// 某些环境不允许脚本聚焦窗口，保留通知本身作为提示。
					}
					try {
						if (typeof shown.close === "function") shown.close();
					} catch (error) {
						// 关闭失败不影响审批面板。
					}
				};
			}
		}

		function permissionLabel(value, labels) {
			const key = permissionText(value);
			if (Object.prototype.hasOwnProperty.call(labels, key)) return labels[key];
			return key || "未知";
		}

		function formatPermissionTime(value) {
			const raw = permissionText(value).trim();
			if (raw === "") return "—";
			let date;
			if (typeof value === "number" || /^[0-9]+(?:\.[0-9]+)?$/.test(raw)) {
				const numeric = Number(raw);
				if (!Number.isFinite(numeric)) return raw;
				date = new Date(numeric < 1e11 ? numeric * 1000 : numeric);
			} else {
				date = new Date(raw);
			}
			if (Number.isNaN(date.getTime())) return raw;
			try {
				return date.toLocaleString("zh-CN", {
					year: "numeric",
					month: "2-digit",
					day: "2-digit",
					hour: "2-digit",
					minute: "2-digit",
					second: "2-digit",
					hour12: false,
				});
			} catch (error) {
				return raw;
			}
		}

		function permissionErrorMessage(error, fallback) {
			if (error && typeof error.message === "string" && error.message.trim() !== "") return error.message;
			return fallback;
		}

		function permissionHistoryStatusClass(status) {
			switch (status) {
				case "answered":
				case "delivered":
				case "granted":
				case "denied":
				case "expired":
				case "cancelled":
				case "canceled":
					return "astronexus-perm-state--" + status;
				default:
					return "";
			}
		}

		// 历史只展示终态；pending 仍由 /pending 的待审批卡片负责，避免同一请求出现两次。
		function permissionHistoryRequests(requests, pendingRequests) {
			const pendingIds = new Set();
			for (const pendingRequest of permissionObjects(pendingRequests)) {
				const pendingId = permissionText(pendingRequest.requestId).trim();
				if (pendingId !== "") pendingIds.add(pendingId);
			}
			const seenIds = new Set();
			const history = [];
			for (const request of permissionObjects(requests)) {
				if (history.length >= PERMISSION_HISTORY_LIMIT) break;
				const status = permissionText(request.status).trim().toLowerCase();
				if (status === "" || status === "pending") continue;
				const requestId = permissionText(request.requestId).trim();
				if (requestId !== "") {
					if (pendingIds.has(requestId) || seenIds.has(requestId)) continue;
					seenIds.add(requestId);
				}
				history.push(request);
			}
			return history;
		}

		// 面板可见性：pending/grants/终态历史任一有内容，或已有加载/操作错误时显示。
		// 历史是异步加载的独立状态；到达后由组件重新渲染自然变为可见，不需要额外的“已隐藏”标志。
		function permissionPanelState(input) {
			const value = permissionObject(input);
			const pending = permissionObjects(value.pending);
			const grants = permissionObjects(value.grants);
			const historyRows = permissionHistoryRequests(value.history, pending);
			const historyError = permissionText(value.historyError);
			const showHistoryHint = historyError !== ""
				&& (historyRows.length > 0 || pending.length > 0 || grants.length > 0);
			const actionError = permissionText(value.actionError);
			const showLoadHint = value.showLoadHint === true;
			const visible = pending.length > 0
				|| grants.length > 0
				|| historyRows.length > 0
				|| showHistoryHint
				|| showLoadHint
				|| actionError !== "";
			return { visible, historyRows, showHistoryHint };
		}

		// 终态请求的展示模型；所有字段都在这里转为安全的可读字符串，组件只按文本渲染。
		function permissionHistoryView(request) {
			const value = permissionObject(request);
			const intent = permissionObject(value.intent);
			const status = permissionText(value.status).trim();
			const statusKey = status.toLowerCase();
			const decision = permissionText(value.decision).trim();
			const decisionKey = decision.toLowerCase();
			return {
				requestId: permissionText(value.requestId),
				capability: permissionText(value.capability) || "未知能力",
				deviceId: permissionText(value.deviceId) || "未知设备",
				taskId: permissionText(value.taskId) || "—",
				status: statusKey,
				statusLabel: statusKey === ""
					? "未知状态"
					: permissionLabel(statusKey, PERMISSION_REQUEST_STATUS_LABELS),
				stateClass: permissionHistoryStatusClass(statusKey),
				decisionLabel: decisionKey === ""
					? "—"
					: permissionLabel(decisionKey, PERMISSION_DECISION_LABELS),
				requestedLabel: permissionLabel(value.requested, PERMISSION_KIND_LABELS),
				scope: permissionText(value.scope) || "—",
				stopWhen: permissionText(value.stopWhen) || "—",
				answeredBy: permissionText(value.answeredBy) || "—",
				createdAt: formatPermissionTime(value.createdAt),
				answeredAt: formatPermissionTime(value.answeredAt),
				deliveredAt: formatPermissionTime(value.deliveredAt),
				expiresAt: formatPermissionTime(value.expiresAt),
				intentWhat: permissionText(intent.what) || "未说明",
			};
		}

		// 终态历史行的纯渲染函数（不包含任何回答/撤销交互）；导出供 Node 展示测试直接检查元素树。
		function permissionHistoryRow(request) {
			const view = permissionHistoryView(request);
			const stateClass = view.stateClass === ""
				? "astronexus-perm-state"
				: "astronexus-perm-state " + view.stateClass;
			return jsx("li", {
				className: "astronexus-perm-card astronexus-perm-history-item",
				"data-permission-status": view.status,
				children: [
					jsx("div", {
						className: "astronexus-perm-card-head",
						children: [
							jsx("span", { className: "astronexus-perm-card-title", children: view.capability }),
							jsx("span", { className: stateClass, children: view.statusLabel }),
							view.decisionLabel !== "—"
								? jsx("span", {
									className: "astronexus-perm-chip",
									children: "决定：" + view.decisionLabel,
								})
								: null,
						],
					}),
					jsx("div", {
						className: "astronexus-perm-meta",
						children: [
							jsx(PermissionMeta, { key: "device", label: "设备", value: view.deviceId }),
							jsx(PermissionMeta, { key: "task", label: "任务", value: view.taskId }),
							jsx(PermissionMeta, { key: "requested", label: "申请", value: view.requestedLabel }),
							jsx(PermissionMeta, { key: "scope", label: "范围", value: view.scope }),
							jsx(PermissionMeta, { key: "stopWhen", label: "停止条件", value: view.stopWhen }),
							jsx(PermissionMeta, { key: "created", label: "创建", value: view.createdAt }),
							jsx(PermissionMeta, { key: "answered", label: "答复", value: view.answeredAt }),
							jsx(PermissionMeta, { key: "delivered", label: "送达", value: view.deliveredAt }),
							jsx(PermissionMeta, { key: "expires", label: "到期", value: view.expiresAt }),
							jsx(PermissionMeta, { key: "answeredBy", label: "答复人", value: view.answeredBy }),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-intent",
						children: jsx("div", {
							className: "astronexus-perm-intent-row",
							children: [
								jsx("span", { className: "astronexus-perm-intent-key", children: "申请目的" }),
								jsx("span", { className: "astronexus-perm-intent-value", children: view.intentWhat }),
							],
						}),
					}),
				],
			});
		}

		function PermissionHistoryRow({ request }) {
			return permissionHistoryRow(request);
		}

		async function permissionRequestJson(url, options) {
			const { headers, ...rest } = options || {};
			let response;
			try {
				response = await fetch(url, {
					credentials: "same-origin",
					cache: "no-store",
					...rest,
					headers: { Accept: "application/json", ...(headers || {}) },
				});
			} catch (failure) {
				if (failure && failure.name === "AbortError") throw failure;
				throw new Error("无法连接服务器，请稍后重试。");
			}
			let payload = null;
			try {
				payload = await response.json();
			} catch (error) {
				payload = null;
			}
			if (!response.ok || payload === null || payload.ok === false) {
				let message = "";
				if (payload && payload.error && typeof payload.error.message === "string") message = payload.error.message;
				if (message === "") {
					message = response.ok ? "服务器响应格式异常" : "请求失败（HTTP " + String(response.status) + "）";
				}
				const error = new Error(message);
				error.status = response.status;
				throw error;
			}
			return payload;
		}

		const SESSION_DELETE_PATH = "/_astronexus/sessions/delete";

		async function deleteSessionRequest(sessionId) {
			if (typeof sessionId !== "string" || sessionId === "") {
				throw new Error("缺少会话标识，无法删除会话。");
			}
			let payload;
			try {
				payload = await permissionRequestJson(SESSION_DELETE_PATH, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ sessionId, confirm: sessionId }),
				});
			} catch (failure) {
				if (failure && failure.status === 409) {
					const error = new Error("会话仍在运行，请先停止会话中的任务后再删除。");
					error.status = 409;
					error.cause = failure;
					throw error;
				}
				throw failure;
			}
			if (!payload || payload.ok !== true || payload.deleted !== true) {
				throw new Error("服务器未确认会话删除。");
			}
			return payload;
		}

		function createSessionDeleteContribution(options) {
			const settings = options || {};
			const confirm = typeof settings.confirm === "function"
				? settings.confirm
				: (text) => window.confirm(text);
			const refresh = typeof settings.refresh === "function"
				? settings.refresh
				: async () => {};
			return {
				id: "astronexus.delete-session",
				target: "session",
				order: 700,
				resolve(target) {
					const sessionId = target && target.sessionId;
					if (typeof sessionId !== "string" || sessionId === "") return [];
					const displayTitle = target.displayTitle ? String(target.displayTitle) : sessionId;
					return [{
						id: "delete",
						label: "删除",
						danger: true,
						separatorBefore: true,
						failureLabel: "删除会话失败",
						run: async () => {
							if (!confirm("确定要删除会话「" + displayTitle + "」吗？删除后无法恢复。")) return;
							await deleteSessionRequest(sessionId);
							await refresh(sessionId);
						},
					}];
				},
			};
		}

		function deviceListState(input) {
			const value = permissionObject(input);
			const devices = permissionObjects(value.devices);
			const loaded = value.loaded === true;
			const loading = value.loading === true;
			const forbidden = value.forbidden === true;
			const error = permissionText(value.error);
			if (forbidden) return { mode: "forbidden", devices: [] };
			if (!loaded && (loading || error === "")) return { mode: "loading", devices: [] };
			if (!loaded && error !== "") return { mode: "error", devices: [] };
			if (devices.length === 0) return { mode: "empty", devices: [] };
			return { mode: "list", devices };
		}

		// SSE 推送的设备列表快照：只接受成功且带数组的载荷，其余一律忽略，保留当前状态。
		function deviceStreamUpdate(payload) {
			const value = permissionObject(payload);
			if (value.ok === false) return null;
			if (!Array.isArray(value.devices)) return null;
			return { devices: permissionObjects(value.devices) };
		}

		function deviceCapabilitiesText(value) {
			const items = Array.isArray(value) ? value : [];
			const parts = [];
			for (const item of items) {
				const text = permissionText(item).trim();
				if (text !== "") parts.push(text);
			}
			return parts.length > 0 ? parts.join("、") : "—";
		}

		// 设备摘要只挑选可展示的元数据字段；不读取、不拼接任何 raw token / hash / 凭据字段。
		function deviceView(device) {
			const value = permissionObject(device);
			const agentId = permissionText(value.agentId).trim();
			const label = permissionText(value.label).trim() || agentId || "未命名设备";
			const kind = permissionText(value.kind).trim() || "unknown";
			const status = permissionText(value.status).trim().toLowerCase() || "unknown";
			const source = permissionText(value.source).trim();
			const online = value.online === true;
			const health = status === "active" ? permissionObject(value.health) : {};
			const healthStatus = permissionText(health.status).trim();
			const healthTask = permissionText(health.taskId).trim();
			const tokens = permissionObjects(value.tokens);
			const tokenCounts = { active: 0, pending: 0, revoked: 0 };
			for (const token of tokens) {
				const state = permissionText(token.state).trim();
				if (Object.prototype.hasOwnProperty.call(tokenCounts, state)) tokenCounts[state] += 1;
			}
			const rotationRequested = value.rotationRequestedAt !== null && value.rotationRequestedAt !== undefined;
			const rawRoute = permissionObject(value.route);
			const hasRoute = value.route !== null && typeof value.route === "object" && !Array.isArray(value.route);
			const routeEnablement = permissionText(rawRoute.enablement).trim();
			const routeOnline = rawRoute.online === true;
			const routeAdvertised = rawRoute.advertised === true;
			const routePrimary = rawRoute.primary === true;
			return {
				agentId,
				label,
				kind,
				kindLabel: permissionLabel(kind, DEVICE_KIND_LABELS),
				kindLegacy: kind === "device",
				status,
				statusLabel: permissionLabel(status, DEVICE_STATUS_LABELS),
				statusClass: status === "revoked" ? "astronexus-device-chip--revoked" : "astronexus-device-chip--active",
				online,
				onlineLabel: online ? "在线" : "离线",
				onlineClass: online ? "astronexus-device-chip--online" : "astronexus-device-chip--offline",
				source,
				sourceLabel: source === "" ? "—" : permissionLabel(source, DEVICE_SOURCE_LABELS),
				healthStatus,
				healthLabel: healthStatus === "" ? "无健康上报" : permissionLabel(healthStatus, DEVICE_HEALTH_LABELS),
				healthDetail: healthStatus === "busy" && healthTask !== "" ? "任务 " + healthTask : "—",
				version: permissionText(value.version).trim() || "—",
				capabilities: deviceCapabilitiesText(value.allow),
				declared: deviceCapabilitiesText(value.declared),
				tokenSummary: "生效 " + String(tokenCounts.active)
					+ " / 待轮换 " + String(tokenCounts.pending)
					+ " / 已吊销 " + String(tokenCounts.revoked),
				rotationPending: value.rotationPending === true,
				rotationRequested,
				rotationState: value.rotationPending === true
					? "轮换进行中"
					: rotationRequested ? "已请求轮换" : "未请求",
				rotationRequestedAt: rotationRequested ? formatPermissionTime(value.rotationRequestedAt) : "—",
				lastSeenAt: formatPermissionTime(value.lastSeenAt),
				createdAt: formatPermissionTime(value.createdAt),
				revokedAt: formatPermissionTime(value.revokedAt),
				revokeReason: permissionText(value.revokeReason).trim() || "—",
				canRotate: status === "active" && value.rotationPending !== true && !rotationRequested,
				canRevoke: status === "active",
				route: {
					present: hasRoute,
					primary: routePrimary,
					primaryLabel: routePrimary ? "主设备" : "",
					enabled: rawRoute.enabled === true,
					enablement: routeEnablement,
					enablementLabel: routeEnablement === ""
						? "未配置"
						: permissionLabel(routeEnablement, DEVICE_ENABLEMENT_LABELS),
					providerName: permissionText(rawRoute.providerName).trim() || "—",
					toolName: permissionText(rawRoute.toolName).trim() || "—",
					requires: deviceCapabilitiesText(rawRoute.requires),
					online: routeOnline,
					onlineLabel: routeOnline ? "在线" : "离线",
					advertised: routeAdvertised,
					advertisedLabel: routeAdvertised ? "已通告" : "未通告",
				},
			};
		}

		function deviceTrimmedLabel(value) {
			const label = permissionText(value).trim();
			if (label === "") throw new Error("设备名称不能为空。");
			if (label.length > DEVICE_LABEL_MAX) throw new Error("设备名称不能超过 " + String(DEVICE_LABEL_MAX) + " 个字符。");
			return label;
		}

		function deviceAgentId(value) {
			const agentId = permissionText(value).trim();
			if (agentId === "") throw new Error("缺少设备 ID。");
			return agentId;
		}

		// 默认省略 kind，让 store 按当前部署的默认值（dsh）落库；旧身份只在显式选择时发送。
		function devicePairRequest(input) {
			const value = permissionObject(input);
			const body = { label: deviceTrimmedLabel(value.label) };
			if (value.legacyKind === true) body.kind = "device";
			return body;
		}

		function deviceRenameRequest(agentId, label) {
			return { agentId: deviceAgentId(agentId), label: deviceTrimmedLabel(label) };
		}

		function deviceRevokeRequest(agentId) {
			return { agentId: deviceAgentId(agentId) };
		}

		function deviceRotateRequest(agentId) {
			return { agentId: deviceAgentId(agentId) };
		}

		function deviceRouteEnableRequest(agentId, enabled) {
			return { agentId: deviceAgentId(agentId), enabled: enabled === true };
		}

		function deviceRoutePrimaryRequest(agentId) {
			return { agentId: deviceAgentId(agentId), primary: true };
		}

		function deviceRouteClearRequest(agentId) {
			return { agentId: deviceAgentId(agentId), clear: true };
		}

		// 禁用与清除覆盖需要二次确认；启用与设为主设备直接执行。
		function deviceRouteConfirmation(action) {
			return action === "route-disable" || action === "route-clear" ? action : "";
		}

		// 路由操作失败按 HTTP 状态给出可操作提示；409 的冲突说明来自服务端，保留原文。
		function deviceRouteErrorMessage(error, fallback) {
			const status = error && typeof error.status === "number" ? error.status : 0;
			if (status === 400) return "路由参数无效（400），请检查输入。";
			if (status === 401) return "登录已失效，请重新登录后再试。";
			if (status === 403) return "无权修改设备路由（仅 owner 可操作）。";
			if (status === 404) return "设备不存在或已被移除。";
			if (status === 409) {
				return "路由配置冲突（409）：" + permissionErrorMessage(error, "请检查主设备或名称设置。");
			}
			return permissionErrorMessage(error, fallback);
		}

		function devicePairingView(pairing) {
			const value = permissionObject(pairing);
			const kind = permissionText(value.kind).trim() || "dsh";
			return {
				code: permissionText(value.code),
				expiresAt: formatPermissionTime(value.expiresAt),
				label: permissionText(value.label).trim() || "未命名设备",
				kind,
				kindLabel: permissionLabel(kind, DEVICE_KIND_LABELS),
				agentId: permissionText(value.agentId).trim(),
			};
		}

		function taskTruncateObjective(text) {
			if (text.length <= TASK_OBJECTIVE_MAX) return text;
			return text.slice(0, TASK_OBJECTIVE_MAX) + "…";
		}

		function taskCreatedSortKey(task) {
			const value = task && task.createdAt;
			if (typeof value === "number" && Number.isFinite(value)) return value;
			const raw = permissionText(value).trim();
			if (raw === "") return 0;
			if (/^[0-9]+(?:\.[0-9]+)?$/.test(raw)) {
				const numeric = Number(raw);
				return Number.isFinite(numeric) ? numeric : 0;
			}
			const parsed = Date.parse(raw);
			return Number.isNaN(parsed) ? 0 : parsed;
		}

		// 任务投影的展示模型：全部字段在这里转为只读文本，组件不拼接原始对象。
		function taskView(task) {
			const value = permissionObject(task);
			const state = permissionText(value.state).trim().toLowerCase() || "unknown";
			const provider = permissionText(value.provider).trim();
			const model = permissionText(value.model).trim();
			const objective = permissionText(value.objective).trim();
			return {
				taskId: permissionText(value.taskId).trim(),
				agentId: permissionText(value.agentId).trim() || "—",
				state,
				stateLabel: permissionLabel(state, TASK_STATUS_LABELS),
				stateClass: "astronexus-task-chip--" + state,
				objective: objective === "" ? "（无目标描述）" : taskTruncateObjective(objective),
				objectiveFull: objective,
				modelLabel: provider !== "" && model !== "" ? provider + "/" + model : model || provider || "—",
				createdAt: formatPermissionTime(value.createdAt),
				endedAt: formatPermissionTime(value.endedAt),
				canStop: state === "pending" || state === "running",
			};
		}

		// 只保留带 taskId 的有效投影，按创建时间倒序；非法条目直接丢弃。
		function taskViews(tasks) {
			const items = permissionObjects(tasks)
				.map((task) => ({ task, sortKey: taskCreatedSortKey(task) }))
				.filter((entry) => permissionText(entry.task.taskId).trim() !== "")
				.sort((left, right) => right.sortKey - left.sortKey);
			return items.map((entry) => taskView(entry.task));
		}

		function taskListState(input) {
			const value = permissionObject(input);
			const tasks = permissionObjects(value.tasks);
			const loaded = value.loaded === true;
			const loading = value.loading === true;
			const forbidden = value.forbidden === true;
			const error = permissionText(value.error);
			if (forbidden) return { mode: "forbidden", tasks: [] };
			if (!loaded && (loading || error === "")) return { mode: "loading", tasks: [] };
			if (!loaded && error !== "") return { mode: "error", tasks: [] };
			if (taskViews(tasks).length === 0) return { mode: "empty", tasks: [] };
			return { mode: "list", tasks };
		}

		// SSE 推送的任务快照：只接受成功且带数组的载荷，其余忽略并保留当前列表。
		function taskStreamUpdate(payload) {
			const value = permissionObject(payload);
			if (value.ok === false) return null;
			if (!Array.isArray(value.tasks)) return null;
			return { tasks: permissionObjects(value.tasks) };
		}

		function taskCancelRequest(input) {
			const value = permissionObject(input);
			const taskId = permissionText(value.taskId).trim();
			if (taskId === "") throw new Error("缺少任务 ID。");
			return { taskId };
		}

		function taskCancelErrorMessage(error, fallback) {
			const status = error && typeof error.status === "number" ? error.status : 0;
			if (status === 401) return "登录已失效，请重新登录后再试。";
			if (status === 403) return "无权停止该任务（仅 owner 或任务所属会话可操作）。";
			if (status === 404) return "任务不存在或已被清理。";
			if (status === 409) return "任务已结束，无法停止。";
			return permissionErrorMessage(error, fallback);
		}

		function PermissionMeta({ label, value }) {
			return jsx("div", {
				className: "astronexus-perm-meta-item",
				children: [
					jsx("span", { className: "astronexus-perm-meta-key", children: label }),
					jsx("span", { className: "astronexus-perm-meta-value", children: value }),
				],
			});
		}

		function PendingRequestCard({ request, onAnswer }) {
			const [busy, setBusy] = useState(false);
			const [paragraphOpen, setParagraphOpen] = useState(false);
			const [stopWhen, setStopWhen] = useState("");
			const requestId = permissionText(request.requestId);
			const intent = permissionObject(request.intent);
			const canSubmit = requestId !== "";
			const trimmedStopWhen = stopWhen.trim();

			const submit = async (decision, kind, nextStopWhen) => {
				if (busy) return;
				if (!canSubmit) return;
				setBusy(true);
				try {
					await onAnswer(requestId, decision, kind, nextStopWhen);
					setParagraphOpen(false);
				} catch {
					// 提交失败原因由外层权限面板统一显示，避免请求被并发处理后提示随卡片消失。
				} finally {
					setBusy(false);
				}
			};

			const openParagraph = () => {
				if (busy || paragraphOpen) return;
				setStopWhen(permissionText(request.stopWhen));
				setParagraphOpen(true);
			};

			const submitParagraph = () => {
				if (trimmedStopWhen === "" || busy) return;
				void submit("grant", "paragraph", trimmedStopWhen);
			};

			const onStopWhenKeyDown = (event) => {
				if (event.key !== "Enter" || (event.nativeEvent && event.nativeEvent.isComposing)) return;
				event.preventDefault();
				submitParagraph();
			};

			return jsx("li", {
				className: "astronexus-perm-card",
				children: [
					jsx("div", {
						className: "astronexus-perm-card-head",
						children: [
							jsx("span", { className: "astronexus-perm-card-title", children: "待审批权限申请" }),
							jsx("span", {
								className: "astronexus-perm-chip",
								children: permissionLabel(request.requested, PERMISSION_KIND_LABELS),
							}),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-meta",
						children: [
							jsx(PermissionMeta, { key: "device", label: "设备", value: permissionText(request.deviceId) || "未知" }),
							jsx(PermissionMeta, { key: "task", label: "任务", value: permissionText(request.taskId) || "—" }),
							jsx(PermissionMeta, { key: "capability", label: "能力", value: permissionText(request.capability) || "—" }),
							jsx(PermissionMeta, { key: "scope", label: "范围", value: permissionText(request.scope) || "—" }),
							jsx(PermissionMeta, { key: "requested", label: "申请", value: permissionLabel(request.requested, PERMISSION_KIND_LABELS) }),
							jsx(PermissionMeta, { key: "created", label: "创建", value: formatPermissionTime(request.createdAt) }),
							jsx(PermissionMeta, { key: "expires", label: "到期", value: formatPermissionTime(request.expiresAt) }),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-intent",
						children: PERMISSION_INTENT_FIELDS.map(([field, label]) =>
							jsx("div", {
								key: field,
								className: "astronexus-perm-intent-row",
								children: [
									jsx("span", { className: "astronexus-perm-intent-key", children: label }),
									jsx("span", {
										className: "astronexus-perm-intent-value",
										children: permissionText(intent[field]) || "未说明",
									}),
								],
							}),
						),
					}),
					jsx("div", {
						className: "astronexus-perm-actions",
						children: [
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: () => { void submit("grant", "permanent"); },
								children: "永久",
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: () => { void submit("grant", "single"); },
								children: "单次",
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: openParagraph,
								"aria-expanded": paragraphOpen,
								children: "段落",
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: () => { void submit("deny"); },
								children: "不予",
							}),
						],
					}),
					paragraphOpen
						? jsx("div", {
							className: "astronexus-perm-editor",
							children: [
								jsx("label", {
									className: "astronexus-perm-field",
									children: [
										jsx("span", { className: "astronexus-perm-label", children: "段落权限的停止条件（必填）" }),
										jsx("input", {
											type: "text",
											className: "astronexus-perm-input",
											value: stopWhen,
											placeholder: "例如：完成本次迁移后",
											autoFocus: true,
											autoComplete: "off",
											spellCheck: false,
											disabled: busy,
											onChange: (event) => setStopWhen(event.target.value),
											onKeyDown: onStopWhenKeyDown,
										}),
									],
								}),
								trimmedStopWhen === ""
									? jsx("span", { className: "astronexus-perm-hint", children: "为空不能提交段落授予；请填写停止条件。" })
									: null,
								jsx("div", {
									className: "astronexus-perm-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-perm-btn astronexus-perm-btn--primary",
											disabled: busy || !canSubmit || trimmedStopWhen === "",
											onClick: submitParagraph,
											children: "确认段落",
										}),
										jsx("button", {
											type: "button",
											className: "astronexus-perm-btn",
											disabled: busy,
											onClick: () => setParagraphOpen(false),
											children: "取消",
										}),
									],
								}),
							],
						})
						: null,
				],
			});
		}

		function GrantRow({ grant, onRevoke }) {
			const [reason, setReason] = useState("user revoked");
			const [busy, setBusy] = useState(false);
			const grantId = permissionText(grant.grantId);
			const state = permissionText(grant.state);
			const canRevoke = state === "active" && grantId !== "";
			const stateClass = state === "active" || state === "consumed" || state === "revoked" || state === "expired"
				? "astronexus-perm-state--" + state
				: "";

			const revoke = async () => {
				if (busy || !canRevoke) return;
				setBusy(true);
				try {
					await onRevoke(grantId, reason);
				} catch {
					// 撤销失败原因由外层权限面板统一显示。
				} finally {
					setBusy(false);
				}
			};

			const onReasonKeyDown = (event) => {
				if (event.key !== "Enter" || (event.nativeEvent && event.nativeEvent.isComposing)) return;
				event.preventDefault();
				void revoke();
			};

			return jsx("li", {
				className: "astronexus-perm-grant",
				children: [
					jsx("div", {
						className: "astronexus-perm-grant-head",
						children: [
							jsx("span", {
								className: "astronexus-perm-card-title",
								children: permissionText(grant.capability) || "未知能力",
							}),
							jsx("span", {
								className: "astronexus-perm-state" + (stateClass === "" ? "" : " " + stateClass),
								children: permissionLabel(state, PERMISSION_STATE_LABELS),
							}),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-meta",
						children: [
							jsx(PermissionMeta, { key: "device", label: "设备", value: permissionText(grant.deviceId) || "未知" }),
							jsx(PermissionMeta, { key: "kind", label: "类型", value: permissionLabel(grant.kind, PERMISSION_KIND_LABELS) }),
							jsx(PermissionMeta, { key: "scope", label: "范围", value: permissionText(grant.scope) || "—" }),
							jsx(PermissionMeta, { key: "stopWhen", label: "停止条件", value: permissionText(grant.stopWhen) || "—" }),
							jsx(PermissionMeta, { key: "created", label: "创建", value: formatPermissionTime(grant.createdAt) }),
							jsx(PermissionMeta, { key: "used", label: "使用", value: formatPermissionTime(grant.usedAt) }),
							jsx(PermissionMeta, { key: "revoked", label: "撤销", value: formatPermissionTime(grant.revokedAt) }),
							jsx(PermissionMeta, { key: "reason", label: "原因", value: permissionText(grant.revokeReason) || "—" }),
							jsx(PermissionMeta, { key: "expires", label: "到期", value: formatPermissionTime(grant.expiresAt) }),
						],
					}),
					canRevoke
						? jsx("div", {
							className: "astronexus-perm-editor",
							children: [
								jsx("label", {
									className: "astronexus-perm-field",
									children: [
										jsx("span", { className: "astronexus-perm-label", children: "撤销原因" }),
										jsx("input", {
											type: "text",
											className: "astronexus-perm-input",
											value: reason,
											placeholder: "user revoked",
											autoComplete: "off",
											spellCheck: false,
											disabled: busy,
											onChange: (event) => setReason(event.target.value),
											onKeyDown: onReasonKeyDown,
										}),
									],
								}),
								jsx("div", {
									className: "astronexus-perm-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-perm-btn astronexus-perm-btn--primary",
											disabled: busy,
											onClick: () => { void revoke(); },
											children: "撤销授予",
										}),
									],
								}),
							],
						})
						: null,
				],
			});
		}

		function PermissionsPanel({ sessionId, inPanel = false }) {
			const [pending, setPending] = useState([]);
			const [grants, setGrants] = useState([]);
			const [history, setHistory] = useState([]);
			const [historyError, setHistoryError] = useState("");
			const [loadError, setLoadError] = useState("");
			const [actionError, setActionError] = useState("");
			const [hasLoaded, setHasLoaded] = useState(false);
			const [reloadToken, setReloadToken] = useState(0);
			const [grantsOpen, setGrantsOpen] = useState(false);
			const [historyOpen, setHistoryOpen] = useState(false);
			const liveStream = useRef(false);
			const notifiedPending = useRef(new Set());
			const [notificationPermission, setNotificationPermission] = useState(() =>
				permissionNotificationPermission(permissionBrowserNotification()));

			const reload = useCallback(() => setReloadToken((value) => value + 1), []);

			// 必须由用户手势触发；按钮只在权限为 default 时显示，浏览器拒绝后静默退化。
			const requestNotifications = useCallback(() => {
				const NotificationCtor = permissionBrowserNotification();
				if (typeof NotificationCtor !== "function" || typeof NotificationCtor.requestPermission !== "function") {
					setNotificationPermission("unsupported");
					return;
				}
				const sync = () => setNotificationPermission(permissionNotificationPermission(NotificationCtor));
				try {
					const result = NotificationCtor.requestPermission(sync);
					if (result && typeof result.then === "function") void result.then(sync, sync);
				} catch (error) {
					sync();
				}
			}, []);

			useEffect(() => {
				let alive = true;
				let timer = null;
				let controller = null;
				let inFlight = false;
				let source = null;

				const load = async () => {
					if (!sessionId) return;
					if (controller) controller.abort();
					controller = new AbortController();
					const signal = controller.signal;
					inFlight = true;
					try {
						const encodedSession = encodeURIComponent(sessionId);
						const [pendingPayload, grantsPayload] = await Promise.all([
							permissionRequestJson(PERMISSION_API + "/pending?sessionId=" + encodedSession, { signal }),
							permissionRequestJson(PERMISSION_API + "/grants?sessionId=" + encodedSession, { signal }),
						]);
						if (!alive) return;
						setPending(permissionObjects(pendingPayload.requests));
						setGrants(permissionObjects(grantsPayload.grants));
						notifiedPending.current = permissionNewPending(
							notifiedPending.current,
							pendingPayload.requests,
						).seen;
						setLoadError("");
						setHasLoaded(true);
					} catch (failure) {
						if (!alive) return;
						if (failure && failure.name === "AbortError") return;
						setLoadError("暂时无法读取设备权限状态，正在重试。");
					} finally {
						if (controller && controller.signal === signal) inFlight = false;
					}
				};

				const startPolling = () => {
					if (timer !== null) return;
					timer = setInterval(() => {
						if (document.hidden || inFlight) return;
						void load();
					}, PERMISSION_POLL_MS);
				};

				const stopPolling = () => {
					if (timer !== null) {
						clearInterval(timer);
						timer = null;
					}
				};

				const stopSource = () => {
					liveStream.current = false;
					if (source === null) return;
					source.removeEventListener("permissions", onStream);
					source.onopen = null;
					source.onerror = null;
					source.close();
					source = null;
				};

				const onStream = (event) => {
					if (!alive || source === null) return;
					let payload;
					try {
						payload = JSON.parse(event.data);
					} catch {
						return;
					}
					const snapshot = permissionStreamSnapshot(payload);
					if (snapshot === null) return;
					liveStream.current = true;
					stopPolling();
					const notificationPlan = permissionNotificationPlan({
						notification: permissionBrowserNotification(),
						seen: notifiedPending.current,
						pending: snapshot.pending,
					});
					notifiedPending.current = notificationPlan.seen;
					for (const item of notificationPlan.notifications) showPermissionNotification(item);
					setPending(snapshot.pending);
					setGrants(snapshot.grants);
					setHistory(snapshot.requests);
					setLoadError("");
					setHistoryError("");
					setHasLoaded(true);
				};

				// 优先 SSE；不可用或断开时回退到 2 秒轮询（EventSource 自身会重连）。
				const connect = () => {
					if (!sessionId || typeof EventSource !== "function") {
						startPolling();
						return;
					}
					stopSource();
					let created;
					try {
						created = new EventSource(
							PERMISSION_API + "/stream?sessionId=" + encodeURIComponent(sessionId),
						);
					} catch {
						startPolling();
						return;
					}
					source = created;
					created.addEventListener("permissions", onStream);
					created.onopen = () => {
						if (source !== created) return;
						liveStream.current = true;
						stopPolling();
					};
					created.onerror = () => {
						if (source !== created) return;
						liveStream.current = false;
						if (!document.hidden) startPolling();
					};
				};

				const onVisibilityChange = () => {
					if (document.hidden) {
						stopPolling();
						stopSource();
						if (controller) controller.abort();
						return;
					}
					stopPolling();
					void load();
					connect();
				};

				if (!document.hidden) {
					void load();
					connect();
				}
				document.addEventListener("visibilitychange", onVisibilityChange);
				return () => {
					alive = false;
					stopPolling();
					stopSource();
					document.removeEventListener("visibilitychange", onVisibilityChange);
					if (controller) controller.abort();
				};
			}, [sessionId, reloadToken]);

			// 历史请求独立轮询：即使该路由失败、变慢或不存在，也不影响待审批/授予的加载与操作。
			useEffect(() => {
				let alive = true;
				let timer = null;
				let controller = null;
				let inFlight = false;

				const loadHistory = async () => {
					if (!sessionId) return;
					if (controller) controller.abort();
					controller = new AbortController();
					const signal = controller.signal;
					inFlight = true;
					try {
						const encodedSession = encodeURIComponent(sessionId);
						const payload = await permissionRequestJson(
							PERMISSION_API + "/requests?sessionId=" + encodedSession
								+ "&limit=" + String(PERMISSION_HISTORY_FETCH_LIMIT),
							{ signal },
						);
						if (!alive || signal.aborted) return;
						setHistory(permissionObjects(payload.requests));
						setHistoryError("");
					} catch (failure) {
						if (!alive || signal.aborted) return;
						if (failure && failure.name === "AbortError") return;
						// 保留上一次成功加载的历史；失败只在历史区提示，不清空列表、不覆盖待审批错误。
						setHistoryError("暂时无法刷新权限请求历史，正在重试。");
					} finally {
						if (controller && controller.signal === signal) inFlight = false;
					}
				};

				const start = () => {
					if (timer !== null) return;
					timer = setInterval(() => {
						if (document.hidden || inFlight || liveStream.current) return;
						void loadHistory();
					}, PERMISSION_POLL_MS);
				};

				const stop = () => {
					if (timer !== null) {
						clearInterval(timer);
						timer = null;
					}
				};

				const onVisibilityChange = () => {
					if (document.hidden) {
						stop();
						if (controller) controller.abort();
						return;
					}
					stop();
					void loadHistory();
					start();
				};

				if (!document.hidden) {
					void loadHistory();
					start();
				}
				document.addEventListener("visibilitychange", onVisibilityChange);
				return () => {
					alive = false;
					stop();
					document.removeEventListener("visibilitychange", onVisibilityChange);
					if (controller) controller.abort();
				};
			}, [sessionId, reloadToken]);

			const answer = useCallback(async (requestId, decision, kind, stopWhen) => {
				const body = { requestId, decision };
				if (kind !== undefined) body.kind = kind;
				if (stopWhen !== undefined) body.stopWhen = stopWhen;
				setActionError("");
				try {
					await permissionRequestJson(PERMISSION_API + "/answer", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					});
				} catch (failure) {
					setActionError("提交失败：" + permissionErrorMessage(failure, "请稍后重试。"));
					throw failure;
				} finally {
					reload();
				}
			}, [reload]);

			const revoke = useCallback(async (grantId, reason) => {
				const trimmed = permissionText(reason).trim();
				const body = {
					grantId,
					reason: trimmed === "" ? "user revoked" : trimmed,
				};
				setActionError("");
				try {
					await permissionRequestJson(PERMISSION_API + "/revoke", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					});
				} catch (failure) {
					setActionError("撤销失败：" + permissionErrorMessage(failure, "请稍后重试。"));
					throw failure;
				} finally {
					reload();
				}
			}, [reload]);

			const activeGrantCount = grants.reduce((count, grant) =>
				count + (permissionText(grant.state) === "active" ? 1 : 0), 0);
			const showLoadHint = hasLoaded && loadError !== "";
			const panel = permissionPanelState({
				pending,
				grants,
				history,
				historyError,
				showLoadHint,
				actionError,
			});
			const historyRows = panel.historyRows;
			const showHistoryHint = panel.showHistoryHint;
			if (!panel.visible && !inPanel) return null;

			return jsx("section", {
				className: "astronexus-perm-root" + (inPanel ? " astronexus-perm-root--panel" : ""),
				"aria-label": "设备权限申请",
				children: [
					!panel.visible
						? jsx("p", {
							className: "astronexus-perm-hint",
							role: "status",
							children: "暂无授权请求",
						})
						: null,
					actionError
						? jsx("p", { className: "astronexus-perm-error", role: "alert", children: actionError })
						: null,
					pending.length > 0 && notificationPermission === "default"
						? jsx("div", {
							className: "astronexus-perm-notify",
							children: [
								jsx("span", {
									className: "astronexus-perm-hint",
									children: "开启浏览器通知，有新审批时提醒。",
								}),
								jsx("button", {
									type: "button",
									className: "astronexus-perm-btn",
									onClick: requestNotifications,
									children: "开启通知",
								}),
							],
						})
						: null,
					pending.length > 0
						? jsx("div", {
							className: "astronexus-perm-section",
							children: [
								jsx("div", {
									className: "astronexus-perm-heading",
									children: [
										jsx("span", { children: "设备权限申请" }),
										jsx("span", {
											className: "astronexus-perm-count",
											children: "待审批 " + String(pending.length) + " 条",
										}),
									],
								}),
								jsx("ul", {
									className: "astronexus-perm-list astronexus-perm-list--pending",
									children: pending.map((request, index) => jsx(PendingRequestCard, {
										key: permissionText(request.requestId) || "pending-" + String(index),
										request,
										onAnswer: answer,
									})),
								}),
							],
						})
						: null,
					grants.length > 0
						? jsx("div", {
							className: "astronexus-perm-section",
							children: [
								jsx("button", {
									type: "button",
									className: "astronexus-perm-toggle",
									"aria-expanded": grantsOpen,
									onClick: () => setGrantsOpen((open) => !open),
									children: [
										jsx("span", { className: "astronexus-perm-chevron", "aria-hidden": true, children: grantsOpen ? "▾" : "▸" }),
										jsx("span", { children: "已授予权限" }),
										jsx("span", {
											className: "astronexus-perm-count",
											children: String(grants.length) + " 条"
												+ (activeGrantCount > 0 ? "，生效 " + String(activeGrantCount) + " 条" : ""),
										}),
									],
								}),
								grantsOpen
									? jsx("ul", {
										className: "astronexus-perm-list astronexus-perm-list--grants",
										children: grants.map((grant, index) => jsx(GrantRow, {
											key: permissionText(grant.grantId) || "grant-" + String(index),
											grant,
											onRevoke: revoke,
										})),
									})
									: null,
							],
						})
						: null,
					historyRows.length > 0
						? jsx("div", {
							className: "astronexus-perm-section",
							children: [
								jsx("button", {
									type: "button",
									className: "astronexus-perm-toggle",
									"aria-expanded": historyOpen,
									onClick: () => setHistoryOpen((open) => !open),
									children: [
										jsx("span", { className: "astronexus-perm-chevron", "aria-hidden": true, children: historyOpen ? "▾" : "▸" }),
										jsx("span", { children: "请求历史" }),
										jsx("span", {
											className: "astronexus-perm-count",
											children: String(historyRows.length) + " 条",
										}),
									],
								}),
								historyOpen
									? jsx("ul", {
										className: "astronexus-perm-list astronexus-perm-list--history",
										children: historyRows.map((request, index) => jsx(PermissionHistoryRow, {
											key: permissionText(request.requestId) || "history-" + String(index),
											request,
										})),
									})
									: null,
								historyError !== ""
									? jsx("p", { className: "astronexus-perm-hint", role: "status", children: historyError })
									: null,
							],
						})
						: null,
					showHistoryHint && historyRows.length === 0
						? jsx("p", { className: "astronexus-perm-hint", role: "status", children: historyError })
						: null,
					showLoadHint
						? jsx("p", { className: "astronexus-perm-hint", role: "status", children: loadError })
						: null,
				],
			});
		}

		function DevicePermissionsSection(props) {
			const sessionId = permissionText(props && props.sessionId);
			if (sessionId === "") return null;
			return jsx(PermissionsPanel, { key: sessionId, sessionId, inPanel: true });
		}

		function DeviceMeta({ label, value }) {
			return jsx("div", {
				className: "astronexus-device-meta-item",
				children: [
					jsx("span", { className: "astronexus-device-meta-key", children: label }),
					jsx("span", { className: "astronexus-device-meta-value", children: value }),
				],
			});
		}

		function DeviceCard({ device, onAction }) {
			const [editing, setEditing] = useState(false);
			const [draft, setDraft] = useState(device.label);
			const [confirm, setConfirm] = useState("");
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");

			useEffect(() => {
				if (!editing) setDraft(device.label);
			}, [device.label, editing]);

			const run = async (action, payload) => {
				if (busy) return;
				setBusy(true);
				setError("");
				try {
					await onAction(action, payload);
					setConfirm("");
					setEditing(false);
				} catch (failure) {
					setError(permissionErrorMessage(failure, "操作失败，请稍后重试。"));
				} finally {
					setBusy(false);
				}
			};

			const healthText = device.healthLabel === "无健康上报" || device.healthDetail === "—"
				? device.healthLabel
				: device.healthLabel + " · " + device.healthDetail;
			const route = device.route;
			const showRoute = route.present === true;
			const confirmInfo = confirm === "revoke"
				? {
					label: "确认吊销设备",
					title: "确认吊销该设备？",
					hint: "吊销后，该设备的现有凭据会被拒绝，该设备待处理的权限审批也会受到影响。此操作不可撤销，只能重新配对或重新导入。",
					buttonClass: "astronexus-device-btn--danger",
					buttonLabel: "确认吊销",
				}
				: confirm === "rotate"
					? {
						label: "确认轮换凭据",
						title: "确认请求轮换凭据？",
						hint: "请求后，设备将在下次认证时领取新 token；新 token 生效后旧 token 失效。该请求本身不会立即吊销旧凭据。",
						buttonClass: "astronexus-device-btn--primary",
						buttonLabel: "确认轮换",
					}
					: confirm === "route-disable"
						? {
							label: "确认禁用设备路由",
							title: "确认禁用该设备的路由？",
							hint: "禁用后该设备的路由不再通告，依赖它的 agent 将无法通过该路由调用。之后可以再次启用。",
							buttonClass: "astronexus-device-btn--danger",
							buttonLabel: "确认禁用",
						}
						: confirm === "route-clear"
							? {
								label: "确认清除设备路由覆盖",
								title: "确认清除该设备的路由覆盖？",
								hint: "清除后，启用状态、主设备标记、provider/tool 名称与 requires 都会恢复为系统推导的默认值，包括手动设置的启用或主设备状态。",
								buttonClass: "astronexus-device-btn--danger",
								buttonLabel: "确认清除",
							}
							: null;

			return jsx("li", {
				className: "astronexus-device-card",
				"data-device-status": device.status,
				children: [
					jsx("div", {
						className: "astronexus-device-card-head",
						children: [
							jsx("span", { className: "astronexus-device-name", children: device.label }),
							jsx("span", { className: "astronexus-device-chip " + device.statusClass, children: device.statusLabel }),
							jsx("span", { className: "astronexus-device-chip " + device.onlineClass, children: device.onlineLabel }),
							jsx("span", { className: "astronexus-device-chip", children: device.kindLabel }),
							showRoute && route.primary
								? jsx("span", { className: "astronexus-device-chip", children: route.primaryLabel })
								: null,
							showRoute
								? jsx("span", { className: "astronexus-device-chip", children: route.enablementLabel })
								: null,
							showRoute
								? jsx("span", { className: "astronexus-device-chip", children: route.advertisedLabel })
								: null,
						],
					}),
					jsx("div", {
						className: "astronexus-device-meta",
						children: [
							jsx(DeviceMeta, { key: "id", label: "设备 ID", value: device.agentId || "—" }),
							jsx(DeviceMeta, { key: "source", label: "来源", value: device.sourceLabel }),
							jsx(DeviceMeta, { key: "lastSeen", label: "最近在线", value: device.lastSeenAt }),
							jsx(DeviceMeta, { key: "version", label: "版本", value: device.version }),
							jsx(DeviceMeta, { key: "health", label: "健康", value: healthText }),
							jsx(DeviceMeta, { key: "capabilities", label: "已授权能力", value: device.capabilities }),
							jsx(DeviceMeta, { key: "declared", label: "声明能力", value: device.declared }),
							showRoute
								? jsx(DeviceMeta, { key: "route-provider", label: "路由 Provider", value: route.providerName })
								: null,
							showRoute
								? jsx(DeviceMeta, { key: "route-tool", label: "路由工具", value: route.toolName })
								: null,
							showRoute
								? jsx(DeviceMeta, { key: "route-requires", label: "路由依赖能力", value: route.requires })
								: null,
							showRoute
								? jsx(DeviceMeta, { key: "route-online", label: "路由在线", value: route.onlineLabel })
								: null,
							jsx(DeviceMeta, { key: "tokens", label: "凭据", value: device.tokenSummary }),
							jsx(DeviceMeta, {
								key: "rotation",
								label: "轮换",
								value: device.rotationRequested
									? device.rotationState + "（" + device.rotationRequestedAt + "）"
									: device.rotationState,
							}),
							jsx(DeviceMeta, { key: "created", label: "创建", value: device.createdAt }),
							device.status === "revoked"
								? jsx(DeviceMeta, { key: "revokedAt", label: "吊销时间", value: device.revokedAt })
								: null,
							device.status === "revoked"
								? jsx(DeviceMeta, { key: "revokeReason", label: "吊销原因", value: device.revokeReason })
								: null,
						],
					}),
					editing
						? jsx("div", {
							className: "astronexus-device-row",
							children: [
								jsx("input", {
									type: "text",
									className: "astronexus-device-input",
									value: draft,
									maxLength: DEVICE_LABEL_MAX,
									placeholder: "设备名称",
									"aria-label": "新设备名称",
									disabled: busy,
									onChange: (event) => setDraft(event.target.value),
								}),
								jsx("button", {
									type: "button",
									className: "astronexus-device-btn astronexus-device-btn--primary",
									disabled: busy,
									onClick: () => { void run("rename", { agentId: device.agentId, label: draft }); },
									children: busy ? "保存中…" : "保存名称",
								}),
								jsx("button", {
									type: "button",
									className: "astronexus-device-btn",
									disabled: busy,
									onClick: () => {
										setEditing(false);
										setError("");
										setDraft(device.label);
									},
									children: "取消",
								}),
							],
						})
						: jsx("div", {
							className: "astronexus-device-actions",
							children: [
								jsx("button", {
									type: "button",
									className: "astronexus-device-btn",
									disabled: busy,
									onClick: () => {
										setDraft(device.label);
										setConfirm("");
										setError("");
										setEditing(true);
									},
									children: "重命名",
								}),
								showRoute && !route.primary
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										disabled: busy,
										onClick: () => { void run("route-primary", { agentId: device.agentId }); },
										children: "设为主设备",
									})
									: null,
								showRoute && route.enablement !== "enabled"
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										disabled: busy,
										onClick: () => { void run("route-enable", { agentId: device.agentId }); },
										children: "启用路由",
									})
									: null,
								showRoute && route.enablement !== "disabled"
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										disabled: busy,
										onClick: () => {
											setConfirm(deviceRouteConfirmation("route-disable"));
											setError("");
										},
										children: "禁用路由",
									})
									: null,
								showRoute
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										disabled: busy,
										onClick: () => {
											setConfirm(deviceRouteConfirmation("route-clear"));
											setError("");
										},
										children: "清除覆盖",
									})
									: null,
								device.canRotate
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										disabled: busy,
										onClick: () => {
											setConfirm("rotate");
											setError("");
										},
										children: "轮换凭据",
									})
									: null,
								device.canRevoke
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn astronexus-device-btn--danger",
										disabled: busy,
										onClick: () => {
											setConfirm("revoke");
											setError("");
										},
										children: "吊销",
									})
									: null,
							],
						}),
					confirmInfo !== null
						? jsx("div", {
							className: "astronexus-device-confirm",
							role: "group",
							"aria-label": confirmInfo.label,
							children: [
								jsx("p", {
									className: "astronexus-device-confirm-title",
									children: confirmInfo.title,
								}),
								jsx("p", {
									className: "astronexus-device-hint",
									children: confirmInfo.hint,
								}),
								jsx("div", {
									className: "astronexus-device-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-device-btn " + confirmInfo.buttonClass,
											disabled: busy,
											onClick: () => { void run(confirm, { agentId: device.agentId }); },
											children: busy ? "提交中…" : confirmInfo.buttonLabel,
										}),
										jsx("button", {
											type: "button",
											className: "astronexus-device-btn",
											disabled: busy,
											onClick: () => {
												setConfirm("");
												setError("");
											},
											children: "取消",
										}),
									],
								}),
							],
						})
						: null,
					error !== ""
						? jsx("p", { className: "astronexus-device-error", role: "alert", children: error })
						: null,
				],
			});
		}

		function DevicePairingCard() {
			const [label, setLabel] = useState("");
			const [legacyKind, setLegacyKind] = useState(false);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");
			const [pairing, setPairing] = useState(null);
			const view = pairing === null ? null : devicePairingView(pairing);

			const generate = async () => {
				if (busy) return;
				setError("");
				let body;
				try {
					body = devicePairRequest({ label, legacyKind });
				} catch (failure) {
					setError(permissionErrorMessage(failure, "请检查设备名称。"));
					return;
				}
				setBusy(true);
				try {
					const payload = await permissionRequestJson(DEVICE_API + "/pair", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					});
					setPairing(permissionObject(payload.pairing));
					setLabel("");
					setLegacyKind(false);
				} catch (failure) {
					setError("生成配对码失败：" + permissionErrorMessage(failure, "请稍后重试。"));
				} finally {
					setBusy(false);
				}
			};

			return jsx("div", {
				className: "astronexus-device-panel",
				children: [
					jsx("h3", { className: "astronexus-device-panel-title", children: "配对设备" }),
					jsx("p", {
						className: "astronexus-device-hint",
						children: "生成一次性配对码，在设备端 runner 完成配对。配对码只显示一次，请勿转发或写入日志。",
					}),
					jsx("div", {
						className: "astronexus-device-field",
						children: [
							jsx("label", { className: "astronexus-device-label", children: "设备名称" }),
							jsx("input", {
								type: "text",
								className: "astronexus-device-input",
								value: label,
								maxLength: DEVICE_LABEL_MAX,
								placeholder: "例如：书房的 Mini",
								"aria-label": "新设备名称",
								disabled: busy,
								onChange: (event) => setLabel(event.target.value),
							}),
						],
					}),
					jsx("details", {
						className: "astronexus-device-advanced",
						children: [
							jsx("summary", { children: "高级选项（旧身份兼容）" }),
							jsx("div", {
								className: "astronexus-device-advanced-body",
								children: jsx("label", {
									className: "astronexus-device-check",
									children: [
										jsx("input", {
											type: "checkbox",
											checked: legacyKind,
											disabled: busy,
											onChange: (event) => setLegacyKind(event.target.checked),
										}),
										jsx("span", {
											children: "使用旧 device 身份（非默认；当前 DSH runner 只公告 kind=dsh，选择后当前 runner 将无法完成配对）",
										}),
									],
								}),
							}),
						],
					}),
					jsx("div", {
						className: "astronexus-device-actions",
						children: jsx("button", {
							type: "button",
							className: "astronexus-device-btn astronexus-device-btn--primary",
							disabled: busy,
							onClick: () => { void generate(); },
							children: busy ? "生成中…" : "生成配对码",
						}),
					}),
					error !== ""
						? jsx("p", { className: "astronexus-device-error", role: "alert", children: error })
						: null,
					view !== null
						? jsx("div", {
							className: "astronexus-device-code-box",
							"aria-live": "polite",
							children: [
								jsx("div", {
									className: "astronexus-device-actions",
									children: [
										jsx("span", { className: "astronexus-device-chip", children: view.kindLabel }),
										jsx("span", { className: "astronexus-device-chip", children: "一次性配对码" }),
									],
								}),
								jsx("code", { className: "astronexus-device-code", children: view.code }),
								jsx("div", {
									className: "astronexus-device-meta",
									children: [
										jsx(DeviceMeta, { key: "label", label: "设备名称", value: view.label }),
										jsx(DeviceMeta, { key: "expires", label: "过期时间", value: view.expiresAt }),
									],
								}),
								jsx("p", {
									className: "astronexus-device-hint",
									children: "该配对码仅显示这一次；配对成功或过期后即失效，刷新或关闭页面后也无法再次查看。配对完成后请点击“移除显示的配对码”清除它。",
								}),
								jsx("div", {
									className: "astronexus-device-actions",
									children: jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										onClick: () => setPairing(null),
										children: "移除显示的配对码",
									}),
								}),
							],
						})
						: null,
				],
			});
		}

		function DeviceManagementSection() {
			const [devices, setDevices] = useState([]);
			const [loaded, setLoaded] = useState(false);
			const [loading, setLoading] = useState(true);
			const [error, setError] = useState("");
			const [forbidden, setForbidden] = useState(false);
			const [reloadToken, setReloadToken] = useState(0);

			useEffect(() => {
				let alive = true;
				const controller = new AbortController();
				setLoading(true);
				(async () => {
					try {
						const payload = await permissionRequestJson(DEVICE_API + "/list", { signal: controller.signal });
						if (!alive) return;
						setDevices(permissionObjects(payload.devices));
						setLoaded(true);
						setError("");
						setForbidden(false);
					} catch (failure) {
						if (!alive || (failure && failure.name === "AbortError")) return;
						const status = failure && typeof failure.status === "number" ? failure.status : 0;
						if (status === 403) {
							setForbidden(true);
							setError("");
						} else if (status === 401) {
							setError("登录已失效，请重新登录后再试。");
						} else {
							setError("暂时无法读取设备列表，请稍后重试。");
						}
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
					controller.abort();
				};
			}, [reloadToken]);

			const refresh = useCallback(() => setReloadToken((value) => value + 1), []);
			const mutate = useCallback(async (action, payload) => {
				const input = permissionObject(payload);
				let route;
				let body;
				if (action === "rename") {
					route = "rename";
					body = deviceRenameRequest(input.agentId, input.label);
				} else if (action === "revoke") {
					route = "revoke";
					body = deviceRevokeRequest(input.agentId);
				} else if (action === "rotate") {
					route = "rotate";
					body = deviceRotateRequest(input.agentId);
				} else if (action === "route-enable") {
					route = "route";
					body = deviceRouteEnableRequest(input.agentId, true);
				} else if (action === "route-disable") {
					route = "route";
					body = deviceRouteEnableRequest(input.agentId, false);
				} else if (action === "route-primary") {
					route = "route";
					body = deviceRoutePrimaryRequest(input.agentId);
				} else if (action === "route-clear") {
					route = "route";
					body = deviceRouteClearRequest(input.agentId);
				} else {
					throw new Error("未知设备操作。");
				}
				try {
					await permissionRequestJson(DEVICE_API + "/" + route, {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					});
				} catch (failure) {
					if (route === "route") throw new Error(deviceRouteErrorMessage(failure, "路由操作失败，请稍后重试。"));
					throw failure;
				}
				setReloadToken((value) => value + 1);
			}, []);

			useEffect(() => {
				if (forbidden) return;
				let alive = true;
				let source = null;
				let pollTimer = null;
				let pollController = null;
				let pollBusy = false;

				const apply = (payload) => {
					const update = deviceStreamUpdate(payload);
					if (!alive || update === null) return false;
					setDevices(update.devices);
					setLoaded(true);
					setForbidden(false);
					setError("");
					return true;
				};

				const pollOnce = async () => {
					if (!alive || pollBusy || document.hidden) return;
					pollBusy = true;
					const controller = new AbortController();
					pollController = controller;
					try {
						const payload = await permissionRequestJson(DEVICE_API + "/list", {
							signal: controller.signal,
						});
						apply(payload);
					} catch (failure) {
						if (failure && failure.name === "AbortError") return;
						// 轮询失败不改写已加载列表；手动刷新仍可用。
					} finally {
						if (pollController === controller) pollController = null;
						pollBusy = false;
					}
				};
				const stopPolling = () => {
					if (pollTimer !== null) {
						clearInterval(pollTimer);
						pollTimer = null;
					}
					if (pollController) {
						pollController.abort();
						pollController = null;
					}
				};
				const startPolling = () => {
					if (!alive || document.hidden || pollTimer !== null) return;
					pollTimer = setInterval(() => { void pollOnce(); }, 5000);
					pollTimer.unref?.();
				};

				const onMessage = (event) => {
					if (!alive || source === null) return;
					let payload;
					try {
						payload = JSON.parse(event.data);
					} catch {
						return;
					}
					apply(payload);
				};
				const stopSource = () => {
					if (source === null) return;
					source.removeEventListener("devices", onMessage);
					source.onopen = null;
					source.onerror = null;
					source.close();
					source = null;
				};
				// 优先 SSE；不可用或断开时回退到 5 秒轮询，手动刷新始终保留。
				const connect = () => {
					if (!alive || typeof EventSource !== "function") {
						startPolling();
						return;
					}
					stopSource();
					let created;
					try {
						created = new EventSource(DEVICE_API + "/stream");
					} catch {
						startPolling();
						return;
					}
					source = created;
					created.addEventListener("devices", onMessage);
					created.onopen = () => {
						if (source !== created) return;
						stopPolling();
					};
					created.onerror = () => {
						if (source !== created) return;
						if (!document.hidden) startPolling();
					};
				};

				const onVisibilityChange = () => {
					if (document.hidden) {
						stopPolling();
						stopSource();
						return;
					}
					stopPolling();
					connect();
					void pollOnce();
				};

				if (!document.hidden) connect();
				document.addEventListener("visibilitychange", onVisibilityChange);
				return () => {
					alive = false;
					stopPolling();
					stopSource();
					document.removeEventListener("visibilitychange", onVisibilityChange);
				};
			}, [forbidden, reloadToken]);

			const state = deviceListState({
				devices,
				loaded,
				loading: loading && !loaded,
				error,
				forbidden,
			});
			const views = state.mode === "list" ? state.devices.map((device) => deviceView(device)) : [];
			const canPair = state.mode === "empty" || state.mode === "list";

			return jsx("section", {
				className: "astronexus-device-root",
				"aria-label": "设备管理",
				children: [
					jsx("div", {
						className: "astronexus-device-header",
						children: [
							jsx("div", {
								className: "astronexus-device-heading",
								children: [
									jsx("h2", { className: "astronexus-device-title", children: "设备管理" }),
									jsx("p", {
										className: "astronexus-device-subtitle",
										children: "C1 设备身份、配对码与凭据。仅 owner 可操作。",
									}),
								],
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-device-btn",
								disabled: loading,
								onClick: refresh,
								children: loading ? "刷新中…" : "刷新",
							}),
						],
					}),
					error !== "" && state.mode === "list"
						? jsx("p", { className: "astronexus-device-error", role: "status", children: error })
						: null,
					loading && loaded
						? jsx("p", { className: "astronexus-device-hint", role: "status", children: "正在刷新设备列表…" })
						: null,
					state.mode === "forbidden"
						? jsx("p", {
							className: "astronexus-device-error",
							role: "alert",
							children: "当前账号无权访问设备管理（仅 owner 可用）。",
						})
						: state.mode === "loading"
							? jsx("p", { className: "astronexus-device-hint", role: "status", children: "正在加载设备列表…" })
							: state.mode === "error"
								? jsx("div", {
									className: "astronexus-device-empty",
									children: [
										jsx("p", { children: error || "暂时无法读取设备列表，请稍后重试。" }),
										jsx("div", {
											className: "astronexus-device-actions",
											children: jsx("button", {
												type: "button",
												className: "astronexus-device-btn",
												onClick: refresh,
												children: "重试",
											}),
										}),
									],
								})
								: state.mode === "empty"
									? jsx("div", {
										className: "astronexus-device-empty",
										children: [
											jsx("p", { children: "还没有设备。" }),
											jsx("p", {
												children: "生成一次性配对码，在设备端 runner 完成配对后会出现在这里。",
											}),
										],
									})
									: jsx("ul", {
										className: "astronexus-device-list",
										children: views.map((view, index) => jsx(DeviceCard, {
											key: view.agentId || "device-" + String(index),
											device: view,
											onAction: mutate,
										})),
									}),
					canPair ? jsx(DevicePairingCard, {}) : null,
				],
			});
		}

		function TaskRow({ task, onStop }) {
			const [busy, setBusy] = useState(false);
			const stop = async () => {
				if (busy || !task.canStop) return;
				if (!confirm("确定要停止任务「" + (task.objectiveFull || task.objective) + "」吗？")) return;
				setBusy(true);
				try {
					await onStop(task.taskId);
				} finally {
					setBusy(false);
				}
			};
			return jsx("li", {
				className: "astronexus-task-row",
				children: [
					jsx("div", {
						className: "astronexus-task-row-head",
						children: [
							jsx("span", {
								className: "astronexus-task-objective",
								title: task.objectiveFull || task.objective,
								children: task.objective,
							}),
							task.canStop
								? jsx("button", {
									type: "button",
									className: "astronexus-task-btn astronexus-task-btn--danger",
									disabled: busy,
									onClick: () => { void stop(); },
									children: busy ? "正在停止…" : "停止",
								})
								: null,
						],
					}),
					jsx("div", {
						className: "astronexus-task-meta",
						children: [
							jsx("span", {
								className: "astronexus-task-chip " + task.stateClass,
								children: task.stateLabel,
							}),
							jsx("span", { className: "astronexus-task-meta-item", children: "设备 " + task.agentId }),
							jsx("span", { className: "astronexus-task-meta-item", children: "模型 " + task.modelLabel }),
							jsx("span", { className: "astronexus-task-meta-item", children: "创建 " + task.createdAt }),
							jsx("span", { className: "astronexus-task-meta-item", children: "结束 " + task.endedAt }),
						],
					}),
				],
			});
		}

		function TaskBoardSection() {
			const [tasks, setTasks] = useState([]);
			const [loaded, setLoaded] = useState(false);
			const [loading, setLoading] = useState(true);
			const [error, setError] = useState("");
			const [forbidden, setForbidden] = useState(false);
			const [actionError, setActionError] = useState("");
			const [reloadToken, setReloadToken] = useState(0);

			useEffect(() => {
				let alive = true;
				const controller = new AbortController();
				setLoading(true);
				(async () => {
					try {
						const payload = await permissionRequestJson(TASK_API + "/list?limit=100", { signal: controller.signal });
						if (!alive) return;
						setTasks(permissionObjects(payload.tasks));
						setLoaded(true);
						setError("");
						setForbidden(false);
					} catch (failure) {
						if (!alive || (failure && failure.name === "AbortError")) return;
						const status = failure && typeof failure.status === "number" ? failure.status : 0;
						if (status === 403) {
							setForbidden(true);
							setError("");
						} else if (status === 401) {
							setError("登录已失效，请重新登录后再试。");
						} else {
							setError("暂时无法读取任务列表，请稍后重试。");
						}
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
					controller.abort();
				};
			}, [reloadToken]);

			const refresh = useCallback(() => setReloadToken((value) => value + 1), []);
			const stopTask = useCallback(async (taskId) => {
				setActionError("");
				try {
					const body = taskCancelRequest({ taskId });
					await permissionRequestJson(TASK_API + "/cancel", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					});
					setReloadToken((value) => value + 1);
					return true;
				} catch (failure) {
					setActionError(taskCancelErrorMessage(failure, "停止任务失败，请稍后重试。"));
					return false;
				}
			}, []);

			useEffect(() => {
				if (forbidden) return;
				let alive = true;
				let source = null;
				let pollTimer = null;
				let pollController = null;
				let pollBusy = false;

				const apply = (payload) => {
					const update = taskStreamUpdate(payload);
					if (!alive || update === null) return false;
					setTasks(update.tasks);
					setLoaded(true);
					setForbidden(false);
					setError("");
					return true;
				};

				const pollOnce = async () => {
					if (!alive || pollBusy || document.hidden) return;
					pollBusy = true;
					const controller = new AbortController();
					pollController = controller;
					try {
						const payload = await permissionRequestJson(TASK_API + "/list?limit=100", {
							signal: controller.signal,
						});
						apply(payload);
					} catch (failure) {
						if (failure && failure.name === "AbortError") return;
					} finally {
						if (pollController === controller) pollController = null;
						pollBusy = false;
					}
				};
				const stopPolling = () => {
					if (pollTimer !== null) {
						clearInterval(pollTimer);
						pollTimer = null;
					}
					if (pollController) {
						pollController.abort();
						pollController = null;
					}
				};
				const startPolling = () => {
					if (!alive || document.hidden || pollTimer !== null) return;
					pollTimer = setInterval(() => { void pollOnce(); }, 5000);
					pollTimer.unref?.();
				};

				const onMessage = (event) => {
					if (!alive || source === null) return;
					let payload;
					try {
						payload = JSON.parse(event.data);
					} catch {
						return;
					}
					apply(payload);
				};
				const stopSource = () => {
					if (source === null) return;
					source.removeEventListener("tasks", onMessage);
					source.onopen = null;
					source.onerror = null;
					source.close();
					source = null;
				};
				// 优先 SSE；不可用或断开时回退到 5 秒轮询，手动刷新始终保留。
				const connect = () => {
					if (!alive || typeof EventSource !== "function") {
						startPolling();
						return;
					}
					stopSource();
					let created;
					try {
						created = new EventSource(TASK_API + "/stream");
					} catch {
						startPolling();
						return;
					}
					source = created;
					created.addEventListener("tasks", onMessage);
					created.onopen = () => {
						if (source !== created) return;
						stopPolling();
					};
					created.onerror = () => {
						if (source !== created) return;
						if (!document.hidden) startPolling();
					};
				};

				const onVisibilityChange = () => {
					if (document.hidden) {
						stopPolling();
						stopSource();
						return;
					}
					stopPolling();
					connect();
					void pollOnce();
				};

				if (!document.hidden) connect();
				document.addEventListener("visibilitychange", onVisibilityChange);
				return () => {
					alive = false;
					stopPolling();
					stopSource();
					document.removeEventListener("visibilitychange", onVisibilityChange);
				};
			}, [forbidden, reloadToken]);

			const state = taskListState({
				tasks,
				loaded,
				loading: loading && !loaded,
				error,
				forbidden,
			});
			const views = state.mode === "list" ? taskViews(state.tasks) : [];

			return jsx("section", {
				className: "astronexus-task-root",
				"aria-label": "任务",
				children: [
					jsx("div", {
						className: "astronexus-task-header",
						children: [
							jsx("div", {
								className: "astronexus-task-heading",
								children: [
									jsx("h2", { className: "astronexus-task-title", children: "任务" }),
									jsx("p", {
										className: "astronexus-task-subtitle",
										children: "设备委托任务的只读列表；可停止待处理或运行中的任务。仅 owner 可操作。",
									}),
								],
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-task-btn",
								disabled: loading,
								onClick: refresh,
								children: loading ? "刷新中…" : "刷新",
							}),
						],
					}),
					error !== "" && state.mode === "list"
						? jsx("p", { className: "astronexus-task-error", role: "status", children: error })
						: null,
					actionError !== ""
						? jsx("p", { className: "astronexus-task-error", role: "alert", children: actionError })
						: null,
					loading && loaded
						? jsx("p", { className: "astronexus-task-hint", role: "status", children: "正在刷新任务列表…" })
						: null,
					state.mode === "forbidden"
						? jsx("p", {
							className: "astronexus-task-error",
							role: "alert",
							children: "当前账号无权访问任务列表（仅 owner 可用）。",
						})
						: state.mode === "loading"
							? jsx("p", { className: "astronexus-task-hint", role: "status", children: "正在加载任务列表…" })
							: state.mode === "error"
								? jsx("div", {
									className: "astronexus-task-empty",
									children: [
										jsx("p", { children: error || "暂时无法读取任务列表，请稍后重试。" }),
										jsx("div", {
											children: jsx("button", {
												type: "button",
												className: "astronexus-task-btn",
												onClick: refresh,
												children: "重试",
											}),
										}),
									],
								})
								: state.mode === "empty"
									? jsx("div", {
										className: "astronexus-task-empty",
										children: [
											jsx("p", { children: "还没有任务。" }),
											jsx("p", {
												children: "设备被委派任务后会出现在这里，列表通过 SSE 实时更新。",
											}),
										],
									})
									: jsx("ul", {
										className: "astronexus-task-list",
										children: views.map((task, index) => jsx(TaskRow, {
											key: task.taskId || "task-" + String(index),
											task,
											onStop: stopTask,
										})),
									}),
				],
			});
		}

		function workspaceErrorMessage(error, fallback) {
			const status = error && typeof error.status === "number" ? error.status : 0;
			if (status === 401) return "登录已失效，请重新登录后再试。";
			if (status === 403) return "当前账号无权执行此操作（仅 owner 可用）。";
			if (status === 404) return "目标不存在或已被清理。";
			return permissionErrorMessage(error, fallback);
		}

		// DSH 0.3 的 sessions.list 是快照对象；旧宿主或测试替身可能仍是函数或数组。
		function workspaceSessionOptions(service = workspaceSessionService) {
			if (!service) return [];
			let list;
			try {
				list = service.list;
			} catch {
				return [];
			}
			let state;
			try {
				if (typeof list === "function") state = list();
				else if (list && typeof list.getSnapshot === "function") state = list.getSnapshot();
				else return [];
			} catch {
				return [];
			}
			const rows = [];
			const push = (id, title) => {
				const text = permissionText(id).trim();
				if (text === "") return;
				rows.push({ id: text, title: permissionText(title).trim() || text });
			};
			if (Array.isArray(state)) {
				for (const item of state) {
					const value = permissionObject(item);
					push(value.id || value.sessionId, value.displayTitle || value.title);
				}
			} else {
				const value = permissionObject(state);
				const ids = Array.isArray(value.ids) ? value.ids : [];
				const byId = permissionObject(value.byId);
				for (const rawId of ids) {
					const id = permissionText(rawId).trim();
					if (id === "") continue;
					const row = permissionObject(byId[id]);
					push(id, row.displayTitle || row.title);
				}
			}
			const seen = new Set();
			return rows.filter((row) => {
				if (seen.has(row.id)) return false;
				seen.add(row.id);
				return true;
			});
		}

		function workspaceRefreshSessions() {
			const service = workspaceSessionService;
			if (!service || typeof service.refresh !== "function") return Promise.resolve();
			try {
				return Promise.resolve(service.refresh()).catch(() => {});
			} catch {
				return Promise.resolve();
			}
		}

		function workspaceUsageStreamSnapshot(value) {
			if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
			if (value.ok === false) return null;
			if (!Array.isArray(value.usage)) return null;
			return permissionObjects(value.usage);
		}

		function workspaceUsageView(usage) {
			const value = permissionObject(usage);
			return {
				usageId: permissionText(value.usageId).trim(),
				capability: permissionText(value.capability).trim() || "未知能力",
				kindLabel: permissionLabel(value.kind, PERMISSION_KIND_LABELS),
				sourceLabel: permissionLabel(value.source, WORKSPACE_USAGE_SOURCE_LABELS),
				deviceId: permissionText(value.deviceId).trim(),
				usedAt: formatPermissionTime(value.usedAt),
				grantId: permissionText(value.grantId).trim(),
				requestId: permissionText(value.requestId).trim(),
				taskId: permissionText(value.taskId).trim(),
				callId: permissionText(value.callId).trim(),
				clientRequestId: permissionText(value.clientRequestId).trim(),
				scope: permissionText(value.scope).trim(),
				stopWhen: permissionText(value.stopWhen).trim(),
				grantedBy: permissionText(value.grantedBy).trim(),
				approvalId: permissionText(value.approvalId).trim(),
			};
		}

		function workspaceUsageListState(input) {
			const value = permissionObject(input);
			const usage = permissionObjects(value.usage);
			const loaded = value.loaded === true;
			const loading = value.loading === true;
			const forbidden = value.forbidden === true;
			const error = permissionText(value.error);
			const sessionId = permissionText(value.sessionId).trim();
			if (forbidden) return { mode: "forbidden", usage: [] };
			if (sessionId === "") return { mode: "no-session", usage: [] };
			if (!loaded && (loading || error === "")) return { mode: "loading", usage: [] };
			if (!loaded && error !== "") return { mode: "error", usage: [] };
			if (usage.length === 0) return { mode: "empty", usage: [] };
			return { mode: "list", usage };
		}

		function workspaceEpisodeView(episode) {
			const value = permissionObject(episode);
			const episodeId = Number(value.episodeId);
			const transcript = permissionObjects(value.transcript);
			const rawLifecycle = permissionText(value.lifecycle).trim();
			const forgottenAt = value.forgottenAt;
			const forgotten = rawLifecycle === "soft_deleted"
				|| (forgottenAt !== null && forgottenAt !== undefined);
			const lifecycle = rawLifecycle || (forgotten ? "soft_deleted" : "active");
			const reflected = value.reflectedAt !== null && value.reflectedAt !== undefined;
			const messages = transcript.map((message) => {
				const role = permissionText(message.role).trim() === "assistant" ? "助手" : "用户";
				return role + "：" + permissionText(message.text);
			}).join("\n");
			return {
				episodeId: Number.isSafeInteger(episodeId) ? episodeId : null,
				sessionId: permissionText(value.sessionId).trim(),
				turn: permissionText(value.turn).trim(),
				lifecycle,
				lifecycleLabel: permissionLabel(lifecycle, WORKSPACE_EPISODE_LIFECYCLE_LABELS),
				forgotten,
				forgottenAt: forgotten ? formatPermissionTime(forgottenAt) : "",
				forgottenReason: permissionText(value.forgottenReason).trim(),
				sourceLabel: permissionLabel(value.source, WORKSPACE_EPISODE_SOURCE_LABELS),
				visibilityLabel: permissionLabel(value.visibility, WORKSPACE_EPISODE_VISIBILITY_LABELS),
				projectId: permissionText(value.projectId).trim(),
				startedAt: formatPermissionTime(value.startedAt),
				endedAt: formatPermissionTime(value.endedAt),
				reflectionLabel: reflected ? "已反思" : "未反思",
				reflectedAt: reflected ? formatPermissionTime(value.reflectedAt) : "",
				attempts: permissionText(value.attempts).trim(),
				endReason: permissionText(value.endReason).trim(),
				toolOutcomeCount: Array.isArray(value.toolOutcomes) ? value.toolOutcomes.length : 0,
				transcriptCount: transcript.length,
				transcriptPreview: permissionTruncate(messages),
			};
		}

		function workspaceEpisodeListState(input) {
			const value = permissionObject(input);
			const episodes = permissionObjects(value.episodes);
			const loaded = value.loaded === true;
			const loading = value.loading === true;
			const forbidden = value.forbidden === true;
			const error = permissionText(value.error);
			if (forbidden) return { mode: "forbidden", episodes: [] };
			if (!loaded && (loading || error === "")) return { mode: "loading", episodes: [] };
			if (!loaded && error !== "") return { mode: "error", episodes: [] };
			if (episodes.length === 0) return { mode: "empty", episodes: [] };
			return { mode: "list", episodes };
		}

		function WorkspaceMeta({ label, value }) {
			if (value === "" || value === null || value === undefined || value === "—") return null;
			return jsx("div", {
				className: "astronexus-ws-meta-item",
				children: [
					jsx("span", { className: "astronexus-ws-meta-key", children: label }),
					jsx("span", { className: "astronexus-ws-meta-value", children: value }),
				],
			});
		}

		function WorkspaceUsageCard({ usage }) {
			return jsx("li", {
				className: "astronexus-ws-card",
				children: [
					jsx("div", {
						className: "astronexus-ws-card-head",
						children: [
							jsx("span", { className: "astronexus-ws-card-title", children: usage.capability }),
							jsx("span", { className: "astronexus-ws-chip", children: usage.kindLabel }),
							jsx("span", { className: "astronexus-ws-chip", children: usage.sourceLabel }),
						],
					}),
					jsx("div", {
						className: "astronexus-ws-meta",
						children: [
							jsx(WorkspaceMeta, { key: "usedAt", label: "使用时间", value: usage.usedAt }),
							jsx(WorkspaceMeta, { key: "device", label: "设备", value: usage.deviceId }),
							jsx(WorkspaceMeta, { key: "grant", label: "授权", value: usage.grantId }),
							jsx(WorkspaceMeta, { key: "request", label: "申请", value: usage.requestId }),
							jsx(WorkspaceMeta, { key: "task", label: "任务", value: usage.taskId }),
							jsx(WorkspaceMeta, { key: "call", label: "调用", value: usage.callId }),
							jsx(WorkspaceMeta, { key: "clientRequest", label: "客户端请求", value: usage.clientRequestId }),
							jsx(WorkspaceMeta, { key: "scope", label: "范围", value: usage.scope }),
							jsx(WorkspaceMeta, { key: "stopWhen", label: "停止条件", value: usage.stopWhen }),
							jsx(WorkspaceMeta, { key: "grantedBy", label: "批准人", value: usage.grantedBy }),
							jsx(WorkspaceMeta, { key: "approval", label: "审批", value: usage.approvalId }),
							jsx(WorkspaceMeta, { key: "usageId", label: "记录", value: usage.usageId }),
						],
					}),
				],
			});
		}

		function WorkspaceUsagePanel() {
			const [sessions, setSessions] = useState(() => workspaceSessionOptions());
			const [selectedId, setSelectedId] = useState("");
			const [manualId, setManualId] = useState("");
			const [usage, setUsage] = useState([]);
			const [loaded, setLoaded] = useState(false);
			const [loading, setLoading] = useState(false);
			const [error, setError] = useState("");
			const [forbidden, setForbidden] = useState(false);
			const [reloadToken, setReloadToken] = useState(0);

			useEffect(() => {
				let unsubscribe = null;
				const list = workspaceSessionService && workspaceSessionService.list;
				const sync = () => setSessions(workspaceSessionOptions());
				if (list && typeof list.subscribe === "function") {
					try {
						unsubscribe = list.subscribe(sync);
					} catch {
						unsubscribe = null;
					}
				}
				void workspaceRefreshSessions().then(sync);
				sync();
				return () => {
					if (typeof unsubscribe === "function") unsubscribe();
				};
			}, []);

			useEffect(() => {
				if (selectedId !== "") return;
				if (sessions.length > 0) setSelectedId(sessions[0].id);
			}, [sessions, selectedId]);

			useEffect(() => {
				if (forbidden) return;
				if (selectedId === "") {
					setUsage([]);
					setLoaded(false);
					setLoading(false);
					setError("");
					return;
				}
				let alive = true;
				const controller = new AbortController();
				setUsage([]);
				setLoaded(false);
				setLoading(true);
				setError("");
				(async () => {
					try {
						const payload = await permissionRequestJson(
							WORKSPACE_PERMISSIONS_API + "/usage?sessionId=" + encodeURIComponent(selectedId) + "&limit=" + String(WORKSPACE_USAGE_LIMIT),
							{ signal: controller.signal },
						);
						if (!alive) return;
						setUsage(permissionObjects(payload.usage));
						setLoaded(true);
						setError("");
						setForbidden(false);
					} catch (failure) {
						if (!alive || (failure && failure.name === "AbortError")) return;
						const status = failure && typeof failure.status === "number" ? failure.status : 0;
						if (status === 403) {
							setForbidden(true);
							setError("");
						} else if (status === 401) {
							setError("登录已失效，请重新登录后再试。");
						} else {
							setError("暂时无法读取权限使用记录，请稍后重试。");
						}
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
					controller.abort();
				};
			}, [selectedId, forbidden, reloadToken]);

			useEffect(() => {
				if (forbidden || selectedId === "") return;
				let alive = true;
				let source = null;
				let pollTimer = null;
				let pollController = null;
				let pollBusy = false;

				const apply = (payload) => {
					const next = workspaceUsageStreamSnapshot(payload);
					if (!alive || next === null) return false;
					setUsage(next);
					setLoaded(true);
					setForbidden(false);
					setError("");
					return true;
				};

				const pollOnce = async () => {
					if (!alive || pollBusy || (typeof document !== "undefined" && document.hidden)) return;
					pollBusy = true;
					const controller = new AbortController();
					pollController = controller;
					try {
						const payload = await permissionRequestJson(
							WORKSPACE_PERMISSIONS_API + "/usage?sessionId=" + encodeURIComponent(selectedId) + "&limit=" + String(WORKSPACE_USAGE_LIMIT),
							{ signal: controller.signal },
						);
						apply(payload);
					} catch (failure) {
						if (failure && failure.name === "AbortError") return;
					} finally {
						if (pollController === controller) pollController = null;
						pollBusy = false;
					}
				};

				const stopPolling = () => {
					if (pollTimer !== null) {
						clearInterval(pollTimer);
						pollTimer = null;
					}
					if (pollController) {
						pollController.abort();
						pollController = null;
					}
				};

				const startPolling = () => {
					if (!alive || pollTimer !== null || (typeof document !== "undefined" && document.hidden)) return;
					pollTimer = setInterval(() => { void pollOnce(); }, WORKSPACE_USAGE_POLL_MS);
					pollTimer.unref?.();
				};

				const onMessage = (event) => {
					if (!alive || source === null) return;
					let payload;
					try {
						payload = JSON.parse(event.data);
					} catch {
						return;
					}
					apply(payload);
				};

				const stopSource = () => {
					if (source === null) return;
					source.removeEventListener("permissions", onMessage);
					source.onopen = null;
					source.onerror = null;
					source.close();
					source = null;
				};

				const connect = () => {
					if (!alive || typeof EventSource !== "function") {
						startPolling();
						return;
					}
					stopSource();
					let created;
					try {
						created = new EventSource(
							WORKSPACE_PERMISSIONS_API + "/stream?sessionId=" + encodeURIComponent(selectedId) + "&limit=" + String(WORKSPACE_USAGE_LIMIT),
						);
					} catch {
						startPolling();
						return;
					}
					source = created;
					created.addEventListener("permissions", onMessage);
					created.onopen = () => {
						if (source !== created) return;
						stopPolling();
					};
					created.onerror = () => {
						if (source !== created) return;
						if (typeof document === "undefined" || !document.hidden) startPolling();
					};
				};

				const onVisibilityChange = () => {
					if (document.hidden) {
						stopPolling();
						stopSource();
						return;
					}
					stopPolling();
					connect();
					void pollOnce();
				};

				if (typeof document === "undefined" || !document.hidden) connect();
				if (typeof document !== "undefined") {
					document.addEventListener("visibilitychange", onVisibilityChange);
				}
				return () => {
					alive = false;
					stopPolling();
					stopSource();
					if (typeof document !== "undefined") {
						document.removeEventListener("visibilitychange", onVisibilityChange);
					}
				};
			}, [selectedId, forbidden, reloadToken]);

			const refresh = useCallback(() => {
				void workspaceRefreshSessions().then(() => setSessions(workspaceSessionOptions()));
				setReloadToken((value) => value + 1);
			}, []);
			const applyManualSession = useCallback(() => {
				const value = manualId.trim();
				if (value === "") return;
				setSelectedId(value);
			}, [manualId]);

			const state = workspaceUsageListState({
				usage,
				loaded,
				loading: loading && !loaded,
				error,
				forbidden,
				sessionId: selectedId,
			});
			const views = state.mode === "list" ? state.usage.map((item) => workspaceUsageView(item)) : [];
			const selectedMissing = selectedId !== "" && !sessions.some((session) => session.id === selectedId);

			return jsx("div", {
				className: "astronexus-ws-panel",
				children: [
					jsx("div", {
						className: "astronexus-ws-toolbar",
						children: [
							jsx("label", {
								className: "astronexus-ws-field",
								children: [
									jsx("span", { className: "astronexus-ws-label", children: "会话" }),
									sessions.length > 0
										? jsx("select", {
											className: "astronexus-ws-select",
											value: selectedId,
											onChange: (event) => {
												const value = permissionText(event.target.value).trim();
												if (value !== "") setSelectedId(value);
											},
											children: [
												selectedMissing
													? jsx("option", { value: selectedId, children: selectedId })
													: null,
												...sessions.map((session) => jsx("option", {
													key: session.id,
													value: session.id,
													children: session.title === session.id
														? session.id
														: session.title + " · " + session.id,
												})),
											],
										})
										: jsx("span", {
											className: "astronexus-ws-hint",
											children: "当前没有可选择的会话，可在下方手动输入会话 ID。",
										}),
								],
							}),
							jsx("label", {
								className: "astronexus-ws-field",
								children: [
									jsx("span", { className: "astronexus-ws-label", children: "手动输入会话 ID" }),
									jsx("input", {
										type: "text",
										className: "astronexus-ws-input",
										value: manualId,
										placeholder: "输入后按回车或点击查看",
										autoComplete: "off",
										spellCheck: false,
										onChange: (event) => setManualId(event.target.value),
										onKeyDown: (event) => {
											if (event.key === "Enter") {
												event.preventDefault();
												applyManualSession();
											}
										},
									}),
								],
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn astronexus-ws-btn--primary",
								disabled: manualId.trim() === "",
								onClick: applyManualSession,
								children: "查看",
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn",
								disabled: loading,
								onClick: refresh,
								children: loading ? "刷新中…" : "刷新",
							}),
						],
					}),
					error !== "" && state.mode === "list"
						? jsx("p", { className: "astronexus-ws-error", role: "status", children: error })
						: null,
					loading && loaded
						? jsx("p", { className: "astronexus-ws-hint", role: "status", children: "正在刷新权限使用记录…" })
						: null,
					state.mode === "forbidden"
						? jsx("p", {
							className: "astronexus-ws-error",
							role: "alert",
							children: "当前账号无权访问权限账本（仅 owner 可用）。",
						})
						: state.mode === "no-session"
							? jsx("div", {
								className: "astronexus-ws-empty",
								children: [
									jsx("p", { children: "尚未选择会话。" }),
									jsx("p", { children: "从上方选择会话，或输入会话 ID 后查看权限使用记录。" }),
								],
							})
							: state.mode === "loading"
								? jsx("p", { className: "astronexus-ws-hint", role: "status", children: "正在加载权限使用记录…" })
								: state.mode === "error"
									? jsx("div", {
										className: "astronexus-ws-empty",
										children: [
											jsx("p", { children: error || "暂时无法读取权限使用记录，请稍后重试。" }),
											jsx("div", {
												children: jsx("button", {
													type: "button",
													className: "astronexus-ws-btn",
													onClick: refresh,
													children: "重试",
												}),
											}),
										],
									})
									: state.mode === "empty"
										? jsx("div", {
											className: "astronexus-ws-empty",
											children: [
												jsx("p", { children: "该会话还没有权限使用记录。" }),
												jsx("p", { children: "设备通过授权执行操作后，记录会出现在这里，并通过 SSE 实时更新。" }),
											],
										})
										: jsx("ul", {
											className: "astronexus-ws-list",
											children: views.map((usageView, index) => jsx(WorkspaceUsageCard, {
												key: usageView.usageId || "usage-" + String(index),
												usage: usageView,
											})),
										}),
				],
			});
		}

		function WorkspaceEpisodeCard({
			episode,
			confirming,
			busy,
			reason,
			onReasonChange,
			onAskForget,
			onCancelForget,
			onConfirmForget,
		}) {
			const title = episode.sessionId !== ""
				? "会话 " + episode.sessionId + (episode.turn !== "" ? " · 第 " + episode.turn + " 轮" : "")
				: "记忆片段";
			const canForget = !episode.forgotten && episode.episodeId !== null;
			return jsx("li", {
				className: "astronexus-ws-card",
				children: [
					jsx("div", {
						className: "astronexus-ws-card-head",
						children: [
							jsx("span", { className: "astronexus-ws-card-title", children: title }),
							episode.episodeId !== null
								? jsx("span", { className: "astronexus-ws-chip", children: "#" + String(episode.episodeId) })
								: null,
							jsx("span", {
								className: "astronexus-ws-chip" + (episode.forgotten ? " astronexus-ws-chip--danger" : ""),
								children: episode.lifecycleLabel,
							}),
						],
					}),
					jsx("div", {
						className: "astronexus-ws-meta",
						children: [
							jsx(WorkspaceMeta, { key: "source", label: "来源", value: episode.sourceLabel }),
							jsx(WorkspaceMeta, { key: "project", label: "项目", value: episode.projectId || "未指定" }),
							jsx(WorkspaceMeta, { key: "visibility", label: "可见性", value: episode.visibilityLabel }),
							jsx(WorkspaceMeta, { key: "started", label: "开始", value: episode.startedAt }),
							jsx(WorkspaceMeta, { key: "ended", label: "结束", value: episode.endedAt }),
							jsx(WorkspaceMeta, { key: "reflection", label: "反思", value: episode.reflectionLabel }),
							jsx(WorkspaceMeta, { key: "reflectedAt", label: "反思时间", value: episode.reflectedAt }),
							jsx(WorkspaceMeta, { key: "attempts", label: "尝试", value: episode.attempts }),
							jsx(WorkspaceMeta, { key: "endReason", label: "结束原因", value: episode.endReason }),
							jsx(WorkspaceMeta, { key: "tools", label: "工具结果", value: String(episode.toolOutcomeCount) }),
							jsx(WorkspaceMeta, { key: "messages", label: "对话消息", value: String(episode.transcriptCount) }),
							jsx(WorkspaceMeta, { key: "forgottenAt", label: "遗忘时间", value: episode.forgottenAt }),
							jsx(WorkspaceMeta, { key: "forgottenReason", label: "遗忘原因", value: episode.forgottenReason }),
						],
					}),
					episode.forgotten
						? jsx("p", {
							className: "astronexus-ws-tombstone",
							children: "该记忆片段已遗忘，对话内容已清除，仅保留墓碑元数据。",
						})
						: episode.transcriptPreview !== ""
							? jsx("pre", { className: "astronexus-ws-transcript", children: episode.transcriptPreview })
							: jsx("p", { className: "astronexus-ws-hint", children: "没有可展示的对话内容。" }),
					canForget
						? confirming
							? jsx("div", {
								className: "astronexus-ws-confirm",
								children: [
									jsx("p", {
										className: "astronexus-ws-confirm-text",
										children: "遗忘后该片段的对话内容会被清除，只保留墓碑元数据，且无法恢复。",
									}),
									jsx("label", {
										className: "astronexus-ws-field",
										children: [
											jsx("span", { className: "astronexus-ws-label", children: "原因（可选）" }),
											jsx("input", {
												type: "text",
												className: "astronexus-ws-input",
												value: reason,
												maxLength: WORKSPACE_FORGET_REASON_MAX,
												placeholder: "例如：不再需要这段记忆",
												autoComplete: "off",
												spellCheck: false,
												disabled: busy,
												onChange: (event) => onReasonChange(event.target.value),
											}),
										],
									}),
									jsx("div", {
										className: "astronexus-ws-actions",
										children: [
											jsx("button", {
												type: "button",
												className: "astronexus-ws-btn astronexus-ws-btn--danger",
												disabled: busy,
												onClick: onConfirmForget,
												children: busy ? "遗忘中…" : "确认遗忘",
											}),
											jsx("button", {
												type: "button",
												className: "astronexus-ws-btn",
												disabled: busy,
												onClick: onCancelForget,
												children: "取消",
											}),
										],
									}),
								],
							})
							: jsx("div", {
								className: "astronexus-ws-actions",
								children: jsx("button", {
									type: "button",
									className: "astronexus-ws-btn astronexus-ws-btn--danger",
									onClick: onAskForget,
									children: "遗忘",
								}),
							})
						: null,
				],
			});
		}

		function WorkspaceEpisodePanel() {
			const [episodes, setEpisodes] = useState([]);
			const [loaded, setLoaded] = useState(false);
			const [loading, setLoading] = useState(true);
			const [error, setError] = useState("");
			const [forbidden, setForbidden] = useState(false);
			const [actionError, setActionError] = useState("");
			const [reloadToken, setReloadToken] = useState(0);
			const [nextBeforeId, setNextBeforeId] = useState(null);
			const [loadingMore, setLoadingMore] = useState(false);
			const [confirmingId, setConfirmingId] = useState(null);
			const [reason, setReason] = useState("");
			const [busyId, setBusyId] = useState(null);

			useEffect(() => {
				let alive = true;
				const controller = new AbortController();
				setLoading(true);
				setActionError("");
				setConfirmingId(null);
				setReason("");
				(async () => {
					try {
						const payload = await permissionRequestJson(
							WORKSPACE_MEMORY_API + "/episode/list?limit=" + String(WORKSPACE_EPISODE_PAGE) + "&includeForgotten=1",
							{ signal: controller.signal },
						);
						if (!alive) return;
						setEpisodes(permissionObjects(payload.episodes));
						setNextBeforeId(typeof payload.nextBeforeId === "number" ? payload.nextBeforeId : null);
						setLoaded(true);
						setError("");
						setForbidden(false);
					} catch (failure) {
						if (!alive || (failure && failure.name === "AbortError")) return;
						const status = failure && typeof failure.status === "number" ? failure.status : 0;
						if (status === 403) {
							setForbidden(true);
							setError("");
						} else if (status === 401) {
							setError("登录已失效，请重新登录后再试。");
						} else {
							setError("暂时无法读取记忆片段，请稍后重试。");
						}
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
					controller.abort();
				};
			}, [reloadToken]);

			const refresh = useCallback(() => setReloadToken((value) => value + 1), []);

			const loadMore = useCallback(async () => {
				if (loadingMore || nextBeforeId === null) return;
				setLoadingMore(true);
				setActionError("");
				try {
					const payload = await permissionRequestJson(
						WORKSPACE_MEMORY_API + "/episode/list?limit=" + String(WORKSPACE_EPISODE_PAGE)
							+ "&includeForgotten=1&beforeId=" + encodeURIComponent(String(nextBeforeId)),
					);
					const extra = permissionObjects(payload.episodes);
					setEpisodes((current) => {
						const seen = new Set(current.map((item) => permissionText(permissionObject(item).episodeId)));
						return current.concat(extra.filter((item) => {
							const id = permissionText(permissionObject(item).episodeId);
							if (seen.has(id)) return false;
							seen.add(id);
							return true;
						}));
					});
					setNextBeforeId(typeof payload.nextBeforeId === "number" ? payload.nextBeforeId : null);
				} catch (failure) {
					setActionError(workspaceErrorMessage(failure, "加载更多记忆片段失败，请稍后重试。"));
				} finally {
					setLoadingMore(false);
				}
			}, [loadingMore, nextBeforeId]);

			const forgetEpisode = useCallback(async (episodeId) => {
				if (busyId !== null) return false;
				const trimmed = reason.trim();
				if (trimmed.length > WORKSPACE_FORGET_REASON_MAX) {
					setActionError("遗忘原因不能超过 " + String(WORKSPACE_FORGET_REASON_MAX) + " 个字符。");
					return false;
				}
				setBusyId(episodeId);
				setActionError("");
				try {
					await permissionRequestJson(WORKSPACE_MEMORY_API + "/episode/forget", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							episodeId,
							...(trimmed === "" ? {} : { reason: trimmed }),
						}),
					});
					setConfirmingId(null);
					setReason("");
					setReloadToken((value) => value + 1);
					return true;
				} catch (failure) {
					if (failure && failure.status === 409) {
						setActionError("该记忆片段已经被遗忘，列表已刷新。");
						setConfirmingId(null);
						setReloadToken((value) => value + 1);
						return false;
					}
					setActionError(workspaceErrorMessage(failure, "遗忘记忆片段失败，请稍后重试。"));
					return false;
				} finally {
					setBusyId(null);
				}
			}, [busyId, reason]);

			const state = workspaceEpisodeListState({
				episodes,
				loaded,
				loading: loading && !loaded,
				error,
				forbidden,
			});
			const views = state.mode === "list" ? state.episodes.map((episode) => workspaceEpisodeView(episode)) : [];

			return jsx("div", {
				className: "astronexus-ws-panel",
				children: [
					jsx("div", {
						className: "astronexus-ws-toolbar",
						children: [
							jsx("p", {
								className: "astronexus-ws-hint",
								children: "最新的记忆片段排在最前；已遗忘的片段只保留墓碑元数据。",
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn",
								disabled: loading,
								onClick: refresh,
								children: loading ? "刷新中…" : "刷新",
							}),
						],
					}),
					error !== "" && state.mode === "list"
						? jsx("p", { className: "astronexus-ws-error", role: "status", children: error })
						: null,
					actionError !== ""
						? jsx("p", { className: "astronexus-ws-error", role: "alert", children: actionError })
						: null,
					loading && loaded
						? jsx("p", { className: "astronexus-ws-hint", role: "status", children: "正在刷新记忆片段…" })
						: null,
					state.mode === "forbidden"
						? jsx("p", {
							className: "astronexus-ws-error",
							role: "alert",
							children: "当前账号无权访问记忆片段（仅 owner 可用）。",
						})
						: state.mode === "loading"
							? jsx("p", { className: "astronexus-ws-hint", role: "status", children: "正在加载记忆片段…" })
							: state.mode === "error"
								? jsx("div", {
									className: "astronexus-ws-empty",
									children: [
										jsx("p", { children: error || "暂时无法读取记忆片段，请稍后重试。" }),
										jsx("div", {
											children: jsx("button", {
												type: "button",
												className: "astronexus-ws-btn",
												onClick: refresh,
												children: "重试",
											}),
										}),
									],
								})
								: state.mode === "empty"
									? jsx("div", {
										className: "astronexus-ws-empty",
										children: [
											jsx("p", { children: "还没有记忆片段。" }),
											jsx("p", { children: "会话轮次结束后，片段会出现在这里；已遗忘的片段以墓碑形式保留。" }),
										],
									})
									: jsx("ul", {
										className: "astronexus-ws-list",
										children: views.map((episodeView, index) => jsx(WorkspaceEpisodeCard, {
											key: episodeView.episodeId === null ? "episode-" + String(index) : "episode-" + String(episodeView.episodeId),
											episode: episodeView,
											confirming: confirmingId !== null && confirmingId === episodeView.episodeId,
											busy: busyId !== null && busyId === episodeView.episodeId,
											reason,
											onReasonChange: setReason,
											onAskForget: () => {
												setConfirmingId(episodeView.episodeId);
												setReason("");
												setActionError("");
											},
											onCancelForget: () => {
												setConfirmingId(null);
												setReason("");
											},
											onConfirmForget: () => {
												void forgetEpisode(episodeView.episodeId);
											},
										})),
									}),
					state.mode === "list" && nextBeforeId !== null
						? jsx("div", {
							className: "astronexus-ws-footer",
							children: [
								jsx("button", {
									type: "button",
									className: "astronexus-ws-btn",
									disabled: loadingMore,
									onClick: () => { void loadMore(); },
									children: loadingMore ? "加载中…" : "加载更多",
								}),
								loadingMore
									? jsx("span", { className: "astronexus-ws-hint", children: "正在加载更早的记忆片段…" })
									: null,
							],
						})
						: null,
				],
			});
		}

		function WorkspaceSection() {
			const [tab, setTab] = useState("usage");
			const tabs = [
				{ id: "usage", label: "权限使用" },
				{ id: "episodes", label: "记忆片段" },
			];
			return jsx("section", {
				className: "astronexus-ws-root",
				"aria-label": "AstroNexus 工作区",
				children: [
					jsx("header", {
						className: "astronexus-ws-header",
						children: [
							jsx("h2", { className: "astronexus-ws-title", children: "AstroNexus 工作区" }),
							jsx("p", {
								className: "astronexus-ws-subtitle",
								children: "集中查看权限使用记录与记忆片段。仅 owner 可访问。",
							}),
						],
					}),
					jsx("div", {
						className: "astronexus-ws-body",
						children: [
							jsx("nav", {
								className: "astronexus-ws-nav",
								"aria-label": "工作区导航",
								children: tabs.map((item) => jsx("button", {
									key: item.id,
									type: "button",
									className: "astronexus-ws-nav-item",
									"aria-current": tab === item.id ? "page" : undefined,
									onClick: () => setTab(item.id),
									children: item.label,
								})),
							}),
							jsx("div", {
								className: "astronexus-ws-content",
								children: tab === "usage"
									? jsx(WorkspaceUsagePanel, { key: "usage" })
									: jsx(WorkspaceEpisodePanel, { key: "episodes" }),
							}),
						],
					}),
				],
			});
		}

		function apply(ctx) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@astronexus/dsh-plugin-ui";
			tag.textContent = permissionsCss + devicesCss + tasksCss + workspaceCss;
			document.head.appendChild(tag);
			workspaceSessionService = ctx && ctx.sessions ? ctx.sessions : null;
			if (ctx && typeof ctx.effect === "function") {
				ctx.effect(() => () => tag.remove());
			}
			loadPermissionNotificationTitle();
			if (ctx && ctx.contextMenus && typeof ctx.contextMenus.register === "function") {
				const refreshSessions = async () => {
					if (!ctx.sessions || typeof ctx.sessions.refresh !== "function") return;
					try {
						await ctx.sessions.refresh();
					} catch (failure) {
						console.warn("[astronexus] refresh sessions failed", failure);
					}
				};
				const contribution = createSessionDeleteContribution({ refresh: refreshSessions });
				if (typeof ctx.effect === "function") {
					ctx.effect(() => ctx.contextMenus.register(contribution));
				} else {
					ctx.contextMenus.register(contribution);
				}
			}
			if (ctx && ctx.slots) {
				ctx.slots.inject("conversation.session.panel.section", () =>
					ctx.slots.register({
						name: "conversation.session.panel.section",
						id: "astronexus-permissions",
						order: 300,
						label: "权限",
					}, DevicePermissionsSection));
				ctx.slots.inject("settings.section", () => {
					const disposeDevices = ctx.slots.register({
						name: "settings.section",
						id: "astronexus-devices",
						order: 30,
						label: "设备管理",
					}, DeviceManagementSection);
					const disposeTasks = ctx.slots.register({
						name: "settings.section",
						id: "astronexus-tasks",
						order: 31,
						label: "任务",
					}, TaskBoardSection);
					const disposeWorkspace = ctx.slots.register({
						name: "settings.section",
						id: "astronexus-workspace",
						order: 29,
						label: "AstroNexus 工作区",
					}, WorkspaceSection);
					return () => {
						if (typeof disposeTasks === "function") disposeTasks();
						if (typeof disposeDevices === "function") disposeDevices();
						if (typeof disposeWorkspace === "function") disposeWorkspace();
					};
				});
			}
		}

		// 只读测试入口：供 Node 单测验证纯展示 helper，UI 运行时不读取。
		exports.__permissionsTest = Object.freeze({
			permissionText,
			permissionObjects,
			permissionStreamSnapshot,
			permissionLabel,
			formatPermissionTime,
			permissionHistoryRequests,
			permissionPanelState,
			permissionHistoryView,
			permissionHistoryRow,
			permissionNotificationPermission,
			permissionNotificationDecision,
			permissionNewPending,
			permissionNotificationContent,
			permissionNotificationPlan,
		});
		exports.__devicesTest = Object.freeze({
			DEVICE_LABEL_MAX,
			deviceListState,
			deviceStreamUpdate,
			deviceView,
			devicePairRequest,
			deviceRenameRequest,
			deviceRevokeRequest,
			deviceRotateRequest,
			devicePairingView,
			DEVICE_ENABLEMENT_LABELS,
			deviceRouteEnableRequest,
			deviceRoutePrimaryRequest,
			deviceRouteClearRequest,
			deviceRouteConfirmation,
			deviceRouteErrorMessage,
		});
		exports.__tasksTest = Object.freeze({
			TASK_OBJECTIVE_MAX,
			TASK_STATUS_LABELS,
			taskView,
			taskViews,
			taskListState,
			taskStreamUpdate,
			taskCancelRequest,
			taskCancelErrorMessage,
		});
		exports.__workspaceTest = Object.freeze({
			workspaceErrorMessage,
			workspaceSessionOptions,
			workspaceUsageStreamSnapshot,
			workspaceUsageView,
			workspaceUsageListState,
			workspaceEpisodeView,
			workspaceEpisodeListState,
			WorkspaceSection,
		});
		exports.__sessionDeleteTest = Object.freeze({
			createSessionDeleteContribution,
			deleteSessionRequest,
		});
		exports.apply = apply;
		exports.inject = ["slots", "contextMenus", "sessions"];
		exports.name = "astronexus-ui";
		return module.exports;
	},
});
