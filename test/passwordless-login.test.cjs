'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { Login } = require('../dist/browser/auth/Login.js')

const page = { url: () => 'https://login.live.com/' }

function createLogin(states) {
    const warnings = []
    const login = Object.create(Login.prototype)
    Object.assign(login, {
        bot: {
            isMobile: false,
            logger: { debug() {}, info() {}, warn: (_mobile, _title, message) => warnings.push(message) },
            signal: { throwIfAborted() {} },
            utils: { wait: async () => {} }
        },
        expiredPasswordlessRequests: 0,
        passwordlessLogin: { handle: async () => {} },
        waitForIdle: async () => {},
        detectCurrentState: async () => ({ state: states.shift(), url: 'https://login.live.com/' })
    })
    const approve = () =>
        login.handleState({ state: 'LOGIN_PASSWORDLESS', url: 'https://login.live.com/' }, page, { email: 'a@b.com' })
    return { login, approve, warnings }
}

test('过期的手机批准请求不算已批准，第二次后明确失败', async () => {
    const { approve, warnings } = createLogin(['FOOTER_ACTION', 'FOOTER_ACTION'])
    assert.equal(await approve(), true)
    await assert.rejects(approve(), /not approved on the phone/)
    assert.equal(warnings.length, 2)
})

test('真正批准后继续登录，并清空过期计数', async () => {
    const { login, approve, warnings } = createLogin(['FOOTER_ACTION', 'KMSI_PROMPT', 'LOGGED_IN'])
    await approve()
    assert.equal(await approve(), true)
    assert.equal(login.expiredPasswordlessRequests, 0)
    assert.equal(await approve(), true)
    assert.equal(warnings.length, 1)
})

test('选择手机批准后，等旧的方式列表消失再继续', async () => {
    const { login } = createLogin([
        'SIGN_IN_METHOD_PICKER',
        'SIGN_IN_METHOD_PICKER',
        'LOGIN_PASSWORDLESS',
        'KMSI_PROMPT'
    ])
    let clicks = 0
    Object.assign(login, {
        selectors: {},
        getSignInMethodOptions: async () => [{}],
        logAvailableSignInMethods() {},
        classifySignInMethod: () => 'AUTHENTICATOR',
        clickSignInMethodOption: async () => Boolean(++clicks),
        checkSelector: async () => true
    })
    const snapshot = { state: 'SIGN_IN_METHOD_PICKER', url: 'https://login.live.com/' }
    assert.equal(await login.handleState(snapshot, page, { email: 'a@b.com' }), true)
    assert.equal(clicks, 1)
    assert.equal((await login.detectCurrentState()).state, 'KMSI_PROMPT')
})
