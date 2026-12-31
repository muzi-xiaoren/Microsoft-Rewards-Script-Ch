const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const { RunCompletionStore, isSuccessfulRun } = require('../dist/core/RunCompletion.js')
const { resolveConfigOverrides } = require('../dist/config/ConfigEnvOverrides.js')
const { AccountData } = require('../dist/rewards/shared/data/AccountData.js')
const example = require('../config.example.json')

const harness = path.join(__dirname, 'fixtures', 'run-coordinator.cjs')

function temporaryDirectory(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewards-completion-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    return dir
}

function run(sessionPath, accounts, config = {}, env = {}) {
    const result = spawnSync(process.execPath, [harness], {
        encoding: 'utf8',
        timeout: 60000,
        env: { ...process.env, ...env, SCENARIO: JSON.stringify({ accounts, config: { sessionPath, ...config } }) }
    })
    const store = new RunCompletionStore(sessionPath, Object.keys(accounts))
    return {
        code: result.status,
        output: result.stdout + result.stderr,
        ran: (result.stdout.match(/^RAN /gm) ?? []).length,
        marked: fs.existsSync(store.file)
    }
}

test('标志重启后有效、次日失效、按账号集合区分、损坏时按未完成处理', t => {
    const dir = temporaryDirectory(t)
    const today = new Date(2026, 9, 10, 13)
    const first = new RunCompletionStore(dir, ['b@example.com', 'A@example.com'])
    assert.equal(first.completedToday(today), false)
    first.markCompleted(today)

    const restarted = new RunCompletionStore(dir, [' a@example.com', 'B@example.com', 'b@example.com'])
    assert.equal(restarted.completedToday(today), true)
    assert.equal(restarted.completedToday(new Date(2026, 9, 11)), false)
    assert.equal(new RunCompletionStore(dir, ['a@example.com']).completedToday(today), false)

    for (const broken of ['incomplete JSON', 'null', '{}', '']) {
        fs.writeFileSync(first.file, broken)
        assert.equal(first.completedToday(today), false, broken)
    }
})

test('文件名与格式和旧版 V4-china 一致', t => {
    const dir = temporaryDirectory(t)
    const store = new RunCompletionStore(dir, ['b@example.com', 'A@example.com'])
    const scope = createHash('sha256').update('["a@example.com","b@example.com"]').digest('hex')
    assert.equal(store.file, path.join(dir, 'run-completion', `${scope}.json`))
    store.markCompleted(new Date(2026, 0, 2))
    assert.equal(fs.readFileSync(store.file, 'utf8'), '{"date":"2026-01-02"}\n')
    assert.deepEqual(fs.readdirSync(path.dirname(store.file)), [`${scope}.json`])
})

test('有失败、缺少或没有账号结果时不算成功', () => {
    assert.equal(isSuccessfulRun([{ success: true }, { success: true }], 2), true)
    assert.equal(isSuccessfulRun([{ success: true }, { success: false }], 2), false)
    assert.equal(isSuccessfulRun([{ success: true }], 2), false)
    assert.equal(isSuccessfulRun([], 0), false)
})

test('配置：示例通过校验，默认开启，环境变量可关闭，旧版多余字段被移除', () => {
    const warnings = []
    const options = { onWarning: message => warnings.push(message) }
    assert.equal(resolveConfigOverrides(example, {}, options).humanize.skipWhenCompletedToday, true)
    assert.deepEqual(warnings, [])

    const older = { ...example }
    delete older.humanize
    assert.equal(resolveConfigOverrides(older, {}, options).humanize.skipWhenCompletedToday, true)

    const env = { CONFIG_HUMANIZE_SKIP_WHEN_COMPLETED: 'false' }
    assert.equal(resolveConfigOverrides(example, env, options).humanize.skipWhenCompletedToday, false)

    const v4 = { ...example, humanize: { enabled: true, skipWhenCompletedToday: false, quietHours: [] } }
    assert.deepEqual(resolveConfigOverrides(v4, {}, options).humanize, { skipWhenCompletedToday: false })
})

for (const clusters of [1, 2]) {
    const mode = `clusters=${clusters}`
    const ok = { 'a@example.com': 'ok', 'b@example.com': 'ok' }

    test(`${mode}：全部成功返回 0 并写标志，再次启动跳过，关闭开关后照常运行`, t => {
        const dir = temporaryDirectory(t)
        const first = run(dir, ok, { clusters })
        assert.equal(first.code, 0, first.output)
        assert.equal(first.ran, 2, first.output)
        assert.equal(first.marked, true, first.output)

        const second = run(dir, ok, { clusters })
        assert.equal(second.code, 0, second.output)
        assert.equal(second.ran, 0, second.output)
        assert.match(second.output, /\[RUN-SKIP\]/)

        const other = run(dir, { ...ok, 'c@example.com': 'ok' }, { clusters })
        assert.equal(other.ran, 3, other.output)

        const forced = run(dir, ok, { clusters, humanize: { skipWhenCompletedToday: false } })
        assert.equal(forced.ran, 2, forced.output)
    })

    for (const outcome of ['throw', 'search-failure'])
        test(`${mode}：${outcome} 返回 1 且不写标志`, t => {
            const result = run(temporaryDirectory(t), { ...ok, 'b@example.com': outcome }, { clusters })
            assert.equal(result.code, 1, result.output)
            assert.equal(result.ran, 2, result.output)
            assert.equal(result.marked, false, result.output)
        })
}

test('clusters=2：worker 崩溃返回 1 且不写标志', t => {
    const result = run(temporaryDirectory(t), { 'a@example.com': 'ok', 'b@example.com': 'crash' }, { clusters: 2 })
    assert.equal(result.code, 1, result.output)
    assert.equal(result.marked, false, result.output)
})

test('取消时返回 143 且不写标志', t => {
    const result = run(temporaryDirectory(t), { 'a@example.com': 'cancel' })
    assert.equal(result.code, 143, result.output)
    assert.equal(result.marked, false, result.output)
})

test('控制 API 把跳过记为 completed，把账号失败记为 partial', async t => {
    const { ProcessManager } = await import(
        pathToFileURL(path.join(__dirname, '../dist/control-api/processManager.js'))
    )
    const dir = temporaryDirectory(t)
    const accounts = { 'a@example.com': 'ok' }
    new RunCompletionStore(dir, Object.keys(accounts)).markCompleted()

    const manager = new ProcessManager({ command: process.execPath, args: [harness], cwd: dir })
    const execute = async scenario => {
        process.env.SCENARIO = JSON.stringify(scenario)
        t.after(() => delete process.env.SCENARIO)
        const exited = new Promise(resolve => manager.once('exit', resolve))
        manager.start()
        return exited
    }
    const skipped = await execute({ accounts, config: { sessionPath: dir } })
    assert.equal(skipped.code, 0)
    assert.equal(skipped.status, 'completed')
    assert.equal(skipped.executionComplete, true)

    // trigger.js 对 code=1 且 partial 且 executionComplete 的运行按正常结束处理，不会重试。
    const failed = await execute({ accounts: { 'b@example.com': 'throw' }, config: { sessionPath: dir } })
    assert.equal(failed.code, 1)
    assert.equal(failed.status, 'partial')
    assert.equal(failed.executionComplete, true)
})

test('额度 GET 请求重试 2 次并保留 deadline', async () => {
    const requests = []
    const bot = {
        activePage: null,
        isMobile: false,
        signal: new AbortController().signal,
        config: { globalTimeout: 1000 },
        accountLocale: { acceptLanguage: 'zh-CN' },
        utils: { parseDuration: Number },
        browser: { userAgentManager: { getRequestHeaders: () => ({}) } },
        sessionState: {
            getCachedCookies: () => [],
            browserRequest: async request => {
                requests.push(request)
                throw new Error('stop here')
            }
        }
    }
    const deadline = Date.now() + 1000
    const data = new AccountData(bot, { reset() {} })
    await assert.rejects(
        data.fetchDashboard('https://www.bing.com/rewards/x', () => ({}), 'node-http', deadline),
        /stop here/
    )
    assert.equal(requests[0].method, 'GET')
    assert.equal(requests[0].retries, 2)
    assert.equal(requests[0].deadline, deadline)
})
