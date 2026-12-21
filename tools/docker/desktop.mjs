#!/usr/bin/env node
// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from 'node:child_process'
import { api, context, logPath, lifecycle } from './engine.mjs'

const args = process.argv.slice(2)
if (args[0] === 'desktop') args.shift()
const [command, ...flags] = args
const usage = 'Usage: docker desktop start | stop | restart | status [--format json] | version | logs [--follow]'
try {
  if (command === 'docker-cli-plugin-metadata') {
    console.log(JSON.stringify({ SchemaVersion: '0.1.0', Vendor: 'Container Intel', Version: '0.1.0', ShortDescription: 'Manage the Docker API for Apple container' }))
  } else if (['start', 'stop', 'restart'].includes(command) && !flags.length) {
    if (command === 'restart') await lifecycle('stop')
    console.log(await lifecycle(command === 'restart' ? 'start' : command))
  } else if (command === 'status' && (!flags.length || flags.join(' ') === '--format json' || flags.join(' ') === '--format=json')) {
    const info = await api('/version').catch(error => {
      if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error
    })
    const status = info ? 'running' : 'stopped'
    console.log(flags.length ? JSON.stringify({ Status: status, Context: context }) : `Container Intel · ${status}`)
  } else if (command === 'version' && !flags.length) {
    console.log(`Container Intel CLI plugin 0.1.0 · ${context}`)
  } else if (command === 'logs' && flags.every(f => ['--follow', '-f'].includes(f))) {
    const result = spawnSync('/usr/bin/tail', ['-n', '200', ...(flags.length ? ['-f'] : []), logPath], { stdio: 'inherit' })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } else if (!command || ['--help', '-h', 'help'].includes(command)) {
    console.log(usage)
  } else throw new Error(usage)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
