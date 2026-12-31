// 由 run-completion.test.cjs 作为子进程启动：真实的 RunCoordinator（含 cluster.fork），只替换账号执行部分。
const cluster = require('node:cluster')
const { RunCoordinator } = require('../../dist/core/RunCoordinator.js')
const { AccountRunner } = require('../../dist/core/AccountRunner.js')
const { AccountState } = require('../../dist/core/AccountState.js')
const { SearchManager } = require('../../dist/rewards/shared/search/SearchManager.js')
const { Logger } = require('../../dist/logging/Logger.js')
const { defaultConfig } = require('../../dist/config/Defaults.js')

const scenario = JSON.parse(process.env.SCENARIO)
const outcomes = scenario.accounts
const cancellation = new AbortController()
const accountState = new AccountState()

const bot = {
    config: { ...defaultConfig, ...scenario.config, accountDelay: { min: 0, max: 0 } },
    currentAccountEmail: null,
    isMobile: false,
    cancellation,
    signal: cancellation.signal,
    accountState,
    userData: {},
    utils: {
        randomNumber: () => 0,
        chunkArray: (list, count) => {
            const size = Math.ceil(list.length / count)
            return Array.from({ length: count }, (_, index) => list.slice(index * size, (index + 1) * size))
        }
    },
    activities: {
        search: async () => {
            throw new Error('search broke')
        }
    },
    recordActivity: (activity, result) => accountState.record(activity, result, false),
    get accountIssues() {
        return accountState.issues
    },
    get activityResults() {
        return accountState.results
    }
}
bot.logger = new Logger(bot)

AccountRunner.prototype.run = async account => {
    console.log(`RAN ${account.email}`)
    const outcome = outcomes[account.email]
    if (outcome === 'crash') process.exit(7)
    if (outcome === 'throw') throw new Error('flow broke')
    if (outcome === 'cancel') cancellation.abort(new Error('Run cancelled'))
    if (outcome === 'search-failure') await new SearchManager(bot).searchDesktop(account)
    return { initialPoints: 10, collectedPoints: 5 }
}

const coordinator = new RunCoordinator(bot, () => {
    throw new Error('unused')
})
coordinator.accounts = Object.keys(outcomes).map(email => ({
    email,
    geoLocale: 'CN',
    langCode: 'zh-CN',
    proxy: { proxyHttp: false, url: '', port: 0, username: '', password: '' }
}))
coordinator.run().then(() => {
    if (cluster.isPrimary && process.connected) process.disconnect()
})
