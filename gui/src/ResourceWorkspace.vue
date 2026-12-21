<script setup lang="ts">
import type { OperationId } from '../operations'
import type { SystemOverview } from './types'
import Activity from './workspaces/Activity.vue'
import Builds from './workspaces/Builds.vue'
import Clusters from './workspaces/Clusters.vue'
import Diagnostics from './workspaces/Diagnostics.vue'
import Kubernetes from './workspaces/Kubernetes.vue'
import Machines from './workspaces/Machines.vue'
import Networks from './workspaces/Networks.vue'

defineProps<{ view: string; customNetworks: boolean; refreshKey: number; overview: SystemOverview; machineTarget?: { id: string; terminal: boolean } }>()
const emit = defineEmits<{ operation: [id: OperationId, values?: Record<string, string>]; opened: [] }>()

function openOperation(id: OperationId, values?: Record<string, string>) {
  emit('operation', id, values)
}
</script>

<template>
  <section class="rw-scope stack">
    <Builds v-if="view === 'builds'" :refresh-key="refreshKey" @operation="openOperation" />
    <Networks v-else-if="view === 'networks'" :refresh-key="refreshKey" :custom-networks="customNetworks" @operation="openOperation" />
    <Clusters v-else-if="view === 'clusters'" :refresh-key="refreshKey" :app-root="overview.paths?.appRoot" @operation="openOperation" />
    <Kubernetes v-else-if="view === 'pods' || view === 'services'" :kind="view" :refresh-key="refreshKey" @operation="openOperation" />
    <Machines v-else-if="view === 'machines'" :refresh-key="refreshKey" :host="overview.host" :target="machineTarget" @opened="emit('opened')" @operation="openOperation" />
    <Activity v-else-if="view === 'activity'" :refresh-key="refreshKey" @operation="openOperation" />
    <Diagnostics v-else-if="view === 'commands' || view === 'devices'" :view="view" :overview="overview" :refresh-key="refreshKey" @operation="openOperation" />
  </section>
</template>

<style>
.rw-scope { container: workspace / inline-size; grid-template-columns: minmax(0, 1fr); align-content: start; }
.rw-scope .panel { min-width: 0; }
.rw-scope .panel-head, .rw-scope .actions { flex-wrap: wrap; }
.rw-scope .panel-head { gap: 12px; }
.rw-scope h3 { margin: 0; font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
.rw-heading { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; min-width: 0; }
.rw-heading > svg { flex: none; color: var(--accent); }
.rw-sub { display: block; font-size: 12px; color: var(--muted); line-height: 1.6; margin-top: 4px; overflow-wrap: anywhere; }
.rw-properties { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 135px), 1fr)); gap: 16px; margin: 0; }
.rw-properties dt { font-size: 12px; color: var(--muted); }
.rw-properties dd { margin: 6px 0 0; font-weight: 500; overflow-wrap: anywhere; }
.rw-scope .rw-note { margin: 0; display: flex; align-items: flex-start; gap: 9px; color: var(--muted); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.rw-note > svg { flex: none; margin-top: 2px; }
.rw-scope td { white-space: normal; overflow-wrap: anywhere; }
.rw-scope td:last-child .actions { justify-content: flex-end; }
.rw-scope th.rw-end { text-align: right; }
.rw-scope .rw-id { min-width: 110px; font-weight: 600; }
.rw-scope .rw-row-actions { width: 1%; white-space: nowrap; }
.rw-scope .rw-row-actions .actions { flex-wrap: nowrap; }
.rw-scope [aria-busy="true"] .panel-head { box-shadow: inset 0 -2px var(--accent-soft); }
@container workspace (max-width: 720px) {
  .rw-scope .rw-table { display: block; min-width: 0; }
  .rw-table thead { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  .rw-table tbody { display: grid; min-width: 0; grid-template-columns: minmax(0, 1fr); }
  .rw-table tbody tr { display: grid; gap: 10px; padding: 16px; border-top: 1px solid var(--line); }
  .rw-scope .rw-table tbody td { border: 0; padding: 0; width: auto; min-width: 0; }
  .rw-table td[data-label] { display: grid; grid-template-columns: 80px minmax(0, 1fr); align-items: center; gap: 8px; justify-items: start; }
  .rw-table td[data-label]::before { content: attr(data-label); font: 12px system-ui; color: var(--muted); }
  .rw-scope .rw-table td:last-child .actions { justify-content: flex-start; flex-wrap: wrap; }
  .rw-table .rw-row-actions { margin-top: 4px; }
}
</style>
