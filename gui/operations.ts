type Field = { key: string; label: string; optional?: boolean; option?: string; initial?: string }
type Operation = {
  group: string
  label: string
  command: string[]
  fields?: Field[]
  json?: boolean
  confirm?: boolean
  macOS26?: boolean
  kubernetes?: boolean
}

const id = { key: 'id', label: '名称或 ID' }
const image = { key: 'image', label: '镜像引用' }
const path = { key: 'path', label: '本机绝对路径' }
const output = { ...path, option: '--output' }
const cluster = { key: 'cluster', label: '集群名称', initial: 'cluster-dev' }
const namespace = { key: 'namespace', label: '命名空间', option: '--namespace', initial: 'default' }

export const operations = {
  inspect: { group: 'containers', label: '查看容器配置', command: ['inspect'], fields: [id], json: true },
  stats: { group: 'activity', label: '容器 CPU、内存和 I/O', command: ['stats', '--no-stream', '--format', 'json'], fields: [{ ...id, optional: true }], json: true },
  commit: { group: 'containers', label: '保存容器为镜像', command: ['commit'], fields: [id, image] },
  copy: { group: 'containers', label: '复制文件', command: ['copy'], fields: [{ key: 'source', label: '源路径（容器:path 或本机绝对路径）' }, { key: 'destination', label: '目标路径（容器:path 或本机绝对路径）' }], confirm: true },
  export: { group: 'containers', label: '导出容器文件系统', command: ['export'], fields: [output, id], confirm: true },
  signal: { group: 'containers', label: '发送信号', command: ['kill'], fields: [{ key: 'signal', label: '信号', option: '--signal', initial: 'TERM' }, id], confirm: true },
  clean: { group: 'containers', label: '清理容器', command: ['clean'], fields: [id], confirm: true },
  prune: { group: 'containers', label: '清理已停止的容器', command: ['prune'], confirm: true },
  imageInspect: { group: 'images', label: '检查镜像', command: ['image', 'inspect'], fields: [image], json: true },
  imageTag: { group: 'images', label: '添加镜像标签', command: ['image', 'tag'], fields: [image, { key: 'target', label: '目标镜像引用' }] },
  imagePush: { group: 'images', label: '推送镜像', command: ['image', 'push'], fields: [image], confirm: true },
  imageLoad: { group: 'images', label: '导入 OCI 归档', command: ['image', 'load'], fields: [{ ...path, option: '--input' }] },
  imageSave: { group: 'images', label: '保存 OCI 归档', command: ['image', 'save'], fields: [output, { key: 'platform', label: '平台（留空自动选择）', option: '--platform', optional: true, initial: 'linux/amd64' }, image], confirm: true },
  imagePrune: { group: 'images', label: '清理闲置镜像', command: ['image', 'prune'], confirm: true },
  volumeCreate: { group: 'volumes', label: '创建卷', command: ['volume', 'create'], fields: [id] },
  volumeInspect: { group: 'volumes', label: '检查卷', command: ['volume', 'inspect'], fields: [id], json: true },
  volumePrune: { group: 'volumes', label: '清理闲置卷', command: ['volume', 'prune'], confirm: true },
  build: { group: 'builds', label: '构建镜像', command: ['build'], fields: [{ ...image, label: '目标镜像标签', option: '--tag' }, { key: 'file', label: 'Dockerfile 路径（可留空）', option: '--file', optional: true }, { ...path, label: '构建上下文目录' }] },
  builderStatus: { group: 'builds', label: '查看构建器', command: ['builder', 'status', '--format', 'json'], json: true },
  builderStart: { group: 'builds', label: '启动构建器', command: ['builder', 'start'] },
  builderStop: { group: 'builds', label: '停止构建器', command: ['builder', 'stop'], confirm: true },
  builderDelete: { group: 'builds', label: '删除构建器', command: ['builder', 'delete'], confirm: true },
  networkList: { group: 'networks', label: '列出自定义网络', command: ['network', 'list', '--format', 'json'], json: true, macOS26: true },
  networkCreate: { group: 'networks', label: '创建网络', command: ['network', 'create'], fields: [id], macOS26: true },
  networkInspect: { group: 'networks', label: '检查网络', command: ['network', 'inspect'], fields: [id], json: true, macOS26: true },
  networkDelete: { group: 'networks', label: '删除网络', command: ['network', 'delete'], fields: [id], confirm: true, macOS26: true },
  dnsList: { group: 'networks', label: '查看本地域名', command: ['system', 'dns', 'list'] },
  clusterList: { group: 'clusters', label: '列出集群与节点', command: ['cluster', 'list', '--nodes', '--format', 'json'], json: true },
  clusterCreate: { group: 'clusters', label: '创建集群', command: ['cluster', 'create'], fields: [{ ...cluster, option: '--name' }, { key: 'workers', label: 'Worker 数量或规格（可留空）', option: '--workers', optional: true }, { key: 'cpus', label: '控制面 CPU（可留空）', option: '--cpus', optional: true }, { key: 'memory', label: '控制面内存（如 4g，可留空）', option: '--memory', optional: true }, { key: 'cni', label: 'CNI 清单路径或 NONE（可留空）', option: '--cni', optional: true }] },
  clusterDelete: { group: 'clusters', label: '删除集群', command: ['cluster', 'delete'], fields: [{ ...cluster, option: '--name' }], confirm: true },
  clusterConfig: { group: 'clusters', label: '写入 kubeconfig', command: ['cluster', 'write-config'], fields: [{ ...cluster, option: '--name' }, { ...path, option: '--kubeconfig' }], confirm: true },
  pods: { group: 'pods', label: '列出 Pods', command: ['get', 'pods', '-o', 'json'], fields: [cluster, namespace], json: true, kubernetes: true },
  podLogs: { group: 'pods', label: '读取 Pod 日志', command: ['logs', '--tail=200'], fields: [cluster, namespace, id], kubernetes: true },
  podDelete: { group: 'pods', label: '删除 Pod', command: ['delete', 'pod', '--wait=false'], fields: [cluster, namespace, id], confirm: true, kubernetes: true },
  services: { group: 'services', label: '列出 Services', command: ['get', 'services', '-o', 'json'], fields: [cluster, namespace], json: true, kubernetes: true },
  serviceDelete: { group: 'services', label: '删除 Service', command: ['delete', 'service', '--wait=false'], fields: [cluster, namespace, id], confirm: true, kubernetes: true },
  machineList: { group: 'machines', label: '列出机器', command: ['machine', 'list', '--format', 'json'], json: true },
  machineCreate: { group: 'machines', label: '创建并启动机器', command: ['machine', 'create'], fields: [{ ...id, option: '--name' }, { key: 'cpus', label: 'CPU 数量（可留空）', option: '--cpus', optional: true }, { key: 'memory', label: '内存（如 4G，可留空）', option: '--memory', optional: true }, { key: 'homeMount', label: 'Home 挂载（ro/rw/none）', option: '--home-mount', optional: true, initial: 'none' }, image] },
  machineInspect: { group: 'machines', label: '检查机器', command: ['machine', 'inspect'], fields: [id], json: true },
  machineLogs: { group: 'machines', label: '读取机器日志', command: ['machine', 'logs', '-n', '200'], fields: [id] },
  machineStop: { group: 'machines', label: '停止机器', command: ['machine', 'stop'], fields: [id], confirm: true },
  machineDelete: { group: 'machines', label: '删除机器', command: ['machine', 'delete'], fields: [id], confirm: true },
  machineDefault: { group: 'machines', label: '设置默认机器', command: ['machine', 'set-default'], fields: [id] },
  disk: { group: 'activity', label: '磁盘使用量', command: ['system', 'df', '--format', 'json'], json: true },
  systemLogs: { group: 'activity', label: '最近五分钟的系统日志', command: ['system', 'logs', '--last', '5m'] },
  version: { group: 'commands', label: '查看运行时版本', command: ['system', 'version'] },
  kernelInstall: { group: 'commands', label: '安装推荐内核', command: ['system', 'kernel', 'set', '--recommended'], confirm: true },
  propertyList: { group: 'commands', label: '查看系统属性', command: ['system', 'property', 'list'] },
  hypervisor: { group: 'devices', label: '探测硬件虚拟化', command: [] },
} satisfies Record<string, Operation>

export type OperationId = keyof typeof operations
export type { Operation }
