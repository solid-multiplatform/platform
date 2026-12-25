/**
 * The `audit` command (design 7.3): the framework's overflow audit over the
 * whole scene as it is now, in the viewport and safe area the host
 * publishes. It is loaded only when a driver or a tour asks for it
 * (automation/commands.ts imports it lazily), so a launch without
 * automation never evaluates it. Pure: it reads the laid-out scene and
 * schedules nothing.
 */
import {
  auditOverflow,
  formatOverflowFinding,
  rootNode,
} from '@solid-multiplatform/platform';
import { useViewport } from '@solid-multiplatform/platform/app';
import type { AuditSummary } from './state';

export function auditScene(route: string): AuditSummary {
  const view = useViewport();
  const report = auditOverflow(rootNode, {
    viewport: { x: 0, y: 0, width: view.width, height: view.height },
    safe: view.safeArea,
  });
  return {
    route,
    count: report.findings.length,
    findings: report.findings.map(formatOverflowFinding),
    textUnmeasured: report.textUnmeasured,
    visited: report.visited,
  };
}
