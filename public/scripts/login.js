/*
 * SillyTavern's login page script (public/scripts/login.js), without jQuery: the login page loads nothing of the
 * app (a visitor who is not signed in gets only public/ and the build), so the few DOM calls are the browser's
 * own. Ids, texts and steps are ST's: the user tiles, discreet login, the password, password recovery with the
 * code the server prints on its console.
 *
 * myTavern's additions: the texts in the page's language (ST's login page is English only; locales/login.json),
 * and what this browser is told of a sign-in (account.ts in the app): the other tabs, and the service worker
 * that keeps each user's pictures apart. And what an admin opens in the admin panel's "Sign-in & limits": a form
 * to create an account (open registration), and buttons to sign in with GitHub or Discord, whose outcome comes
 * back to this page as ?oauth=<code> (server/oauth.ts).
 */

/**
 * CRSF token for requests.
 */
let csrfToken = '';
let discreetLogin = false;

/** the language's strings (locales/login.json), keyed by the English text as ST's locale files are */
let strings = {};

const $ = id => document.getElementById(id);
const show = (id, visible = true) => { $(id).style.display = visible ? '' : 'none'; };
const isShown = id => $(id).style.display !== 'none' && $(id).offsetParent !== null;
const translate = text => strings[text] ?? text;
/** A text whose locale key has ${0}, ${1}…, filled in with `values` (as ST's t template tag does). */
const translateWith = (key, ...values) => translate(key).replace(/\$\{(\d+)\}/g, (_, i) => String(values[Number(i)]));

/** The page's language, picked as the app picks it (src/web/i18n.ts): localStorage `language`, then the browser. */
async function loadStrings() {
    let wanted = 'en';
    try {
        wanted = String(localStorage.getItem('language') || navigator.language || 'en').toLowerCase();
    } catch {
        wanted = String(navigator.language || 'en').toLowerCase();
    }
    if (wanted.split('-')[0] === 'en') return;
    try {
        const all = await (await fetch('/locales/login.json')).json();
        const lang = all[wanted] ? wanted : Object.keys(all).find(l => l.split('-')[0] === wanted.split('-')[0]);
        if (!lang) return;
        strings = all[lang];
        document.documentElement.lang = lang;
    } catch (error) {
        console.warn('Login page strings not loaded', error);
    }
}

/** ST's applyLocale: `data-i18n="key"` sets the text, `[attr]key` an attribute. */
function applyLocale() {
    for (const el of document.querySelectorAll('[data-i18n]')) {
        for (const part of (el.dataset.i18n ?? '').split(';')) {
            const m = part.match(/^\[([^\]]+)\](.+)$/);
            if (m) {
                if (strings[m[2]]) el.setAttribute(m[1], strings[m[2]]);
            } else if (part && strings[part]) {
                el.textContent = strings[part];
            }
        }
    }
}

/** The service worker keeps each user's pictures and cards apart, and none while nobody is signed in (public/sw.js). */
function tellWorker(handle) {
    try {
        navigator.serviceWorker?.controller?.postMessage({ type: 'mt-account', enabled: true, handle });
    } catch { /* no worker */ }
}

/** A sign-in: the worker, and the other tabs of this browser, which load again as this user (src/web/account.ts). */
function signedIn(handle) {
    tellWorker(handle);
    try {
        localStorage.setItem('mytavern:user', handle);
    } catch { /* storage unavailable */ }
}

/**
 * Gets a CSRF token from the server.
 * @returns {Promise<string>} CSRF token
 */
async function getCsrfToken() {
    const response = await fetch('/csrf-token');
    const data = await response.json();
    return data.token;
}

/**
 * Gets a list of users from the server.
 * @returns {Promise<object>} List of users
 */
async function getUserList() {
    const response = await fetch('/api/users/list', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
        },
    });

    if (!response.ok) {
        const errorData = await response.json();
        return displayError(errorData.error || 'An error occurred');
    }

    if (response.status === 204) {
        discreetLogin = true;
        return [];
    }

    const userListObj = await response.json();
    console.log(userListObj);
    return userListObj;
}

/**
 * Requests a recovery code for the user.
 * @param {string} handle User handle
 * @returns {Promise<void>}
 */
async function sendRecoveryPart1(handle) {
    const response = await fetch('/api/users/recover-step1', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ handle }),
    });

    if (!response.ok) {
        const errorData = await response.json();
        return displayError(errorData.error || 'An error occurred');
    }

    showRecoveryBlock();
}

/**
 * Sets a new password for the user using the recovery code.
 * @param {string} handle User handle
 * @param {string} code Recovery code
 * @param {string} newPassword New password
 * @returns {Promise<void>}
 */
async function sendRecoveryPart2(handle, code, newPassword) {
    const recoveryData = {
        handle,
        code,
        newPassword,
    };

    const response = await fetch('/api/users/recover-step2', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify(recoveryData),
    });

    if (!response.ok) {
        const errorData = await response.json();
        return displayError(errorData.error || 'An error occurred');
    }

    console.log(`Successfully recovered password for ${handle}!`);
    await performLogin(handle, newPassword);
}

/**
 * Attempts to log in the user.
 * @param {string} handle User's handle
 * @param {string} password User's password
 * @returns {Promise<void>}
 */
async function performLogin(handle, password) {
    const userInfo = {
        handle: handle,
        password: password,
    };

    try {
        const response = await fetch('/api/users/login', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-CSRF-Token': csrfToken,
            },
            body: JSON.stringify(userInfo),
        });

        if (!response.ok) {
            const errorData = await response.json();
            return displayError(errorData.error || 'An error occurred');
        }

        const data = await response.json();

        if (data.handle) {
            console.log(`Successfully logged in as ${handle}!`);
            signedIn(data.handle);
            redirectToHome();
        }
    } catch (error) {
        console.error('Error logging in:', error);
        displayError(String(error));
    }
}

/**
 * Handles the user selection event.
 * @param {object} user User object
 * @returns {Promise<void>}
 */
async function onUserSelected(user) {
    // No password, just log in
    if (!user.password) {
        return await performLogin(user.handle, '');
    }

    show('passwordRecoveryBlock', false);
    show('passwordEntryBlock');
    $('loginButton').onclick = async () => {
        const password = String($('userPassword').value);
        await performLogin(user.handle, password);
    };

    $('recoverPassword').onclick = () => {
        void sendRecoveryPart1(user.handle);
        return false;
    };

    $('sendRecovery').onclick = async () => {
        const code = String($('recoveryCode').value);
        const newPassword = String($('newPassword').value);
        await sendRecoveryPart2(user.handle, code, newPassword);
    };

    // the tile chosen, as the password is for it
    for (const tile of document.querySelectorAll('#userList .userSelect')) {
        tile.classList.toggle('selected', tile.dataset.handle === user.handle);
    }
    $('userPassword').focus();
    displayError('');
}

/**
 * Displays an error message to the user.
 * @param {string} message Error message
 */
function displayError(message) {
    $('errorMessage').textContent = translate(message);
}

/**
 * Redirects the user to the home page.
 * Preserves the query string.
 */
function redirectToHome() {
    // Create a URL object based on the current location
    const currentUrl = new URL(window.location.href);

    // After a login there's no need to preserve the
    // noauto parameter (if present)
    currentUrl.searchParams.delete('noauto');

    // Set the pathname to root and keep the updated query string
    currentUrl.pathname = '/';

    // Redirect to the new URL
    window.location.href = currentUrl.toString();
}

/**
 * Hides the password entry block and shows the password recovery block.
 */
function showRecoveryBlock() {
    show('passwordEntryBlock', false);
    show('passwordRecoveryBlock');
    displayError('');
}

/**
 * Hides the password recovery block and shows the password entry block.
 */
function onCancelRecoveryClick() {
    show('passwordRecoveryBlock', false);
    show('passwordEntryBlock');
    displayError('');
}

/**
 * Configures the login page for normal login.
 * @param {import('../../src/users').UserViewModel[]} userList List of users
 */
function configureNormalLogin(userList) {
    console.log('Discreet login is disabled');
    show('handleEntryBlock', false);
    show('normalLoginPrompt');
    show('discreetLoginPrompt', false);
    console.log(userList);
    for (const user of userList) {
        const userBlock = document.createElement('div');
        userBlock.className = 'userSelect';
        userBlock.dataset.handle = user.handle;
        const avatarBlock = document.createElement('div');
        avatarBlock.className = 'avatar';
        const img = document.createElement('img');
        img.src = user.avatar;
        img.alt = '';
        avatarBlock.append(img);
        userBlock.append(avatarBlock);
        const name = document.createElement('span');
        name.className = 'userName';
        name.textContent = user.name;
        const handle = document.createElement('small');
        handle.className = 'userHandle';
        handle.textContent = user.handle;
        userBlock.append(name, handle);
        userBlock.addEventListener('click', () => onUserSelected(user));
        $('userList').append(userBlock);
    }
}

/**
 * Configures the login page for discreet login.
 */
function configureDiscreetLogin() {
    console.log('Discreet login is enabled');
    show('handleEntryBlock');
    show('normalLoginPrompt', false);
    show('discreetLoginPrompt');
    show('userList', false);
    show('passwordRecoveryBlock', false);
    show('passwordEntryBlock');
    $('loginButton').onclick = async () => {
        const handle = String($('userHandle').value);
        const password = String($('userPassword').value);
        await performLogin(handle, password);
    };

    $('recoverPassword').onclick = () => {
        const handle = String($('userHandle').value);
        void sendRecoveryPart1(handle);
        return false;
    };

    $('sendRecovery').onclick = async () => {
        const handle = String($('userHandle').value);
        const code = String($('recoveryCode').value);
        const newPassword = String($('newPassword').value);
        await sendRecoveryPart2(handle, code, newPassword);
    };
}

// ---- myTavern: open registration and the sign-in providers ------------------------------------------------

/**
 * What the server offers besides the users (server/accounts.ts /api/users/sign-in-options): registration, its
 * password rule, the providers. Nothing when the server is older or says nothing.
 */
async function getSignInOptions() {
    try {
        const response = await fetch('/api/users/sign-in-options');
        return response.ok ? await response.json() : null;
    } catch {
        return null;
    }
}

/** What the provider's return to this page (?oauth=<code>, server/oauth.ts) means. */
const OAUTH_OUTCOMES = {
    'state': 'The sign-in took too long or was started in another browser. Try again.',
    'denied': 'The sign-in was cancelled.',
    'failed': 'Signing in with the provider failed. Try again later, or ask your admin.',
    'provider-off': 'This way of signing in is not available.',
    'not-linked': 'No account here is linked to that account, and new accounts can\'t be made this way. Sign in with your password and link it in your account, or ask your admin.',
    'disabled': 'User is disabled',
    'guild': 'Your Discord account is not in a server, or does not have a role, that this site admits.',
};

/** The message of a provider's return, shown once: the address loses its ?oauth so a reload does not repeat it. */
function showOAuthOutcome() {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('oauth');
    if (!code) return;
    url.searchParams.delete('oauth');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
    displayError(OAUTH_OUTCOMES[code] ?? OAUTH_OUTCOMES.failed);
}

let registering = false;
let minPasswordLength = 0;
/** whether the handle was typed rather than made from the name */
let handleTyped = false;
let slugTimer = 0;

/** The register form in place of the users and the password, or back. */
function showRegister(visible) {
    registering = visible;
    show('registerBlock', visible);
    show('registerPrompt', visible);
    show('userListBlock', !visible);
    show('otherLoginBlock', !visible);
    show(discreetLogin ? 'discreetLoginPrompt' : 'normalLoginPrompt', !visible);
    displayError('');
    if (visible) $('registerName').focus();
}

/** The handle as the server would make it from the name (its slug rule), while the handle was not typed. */
function onRegisterNameInput() {
    if (handleTyped) return;
    clearTimeout(slugTimer);
    const text = String($('registerName').value);
    slugTimer = setTimeout(async () => {
        if (!text.trim()) {
            $('registerHandle').value = '';
            return;
        }
        try {
            const response = await fetch('/api/users/register-slugify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
                body: JSON.stringify({ text }),
            });
            if (response.ok && !handleTyped) $('registerHandle').value = await response.text();
        } catch { /* the handle stays as it is */ }
    }, 250);
}

async function performRegister() {
    const name = String($('registerName').value).trim();
    const handle = String($('registerHandle').value).trim();
    const password = String($('registerPassword').value);
    if (!name || !handle) return displayError('Missing required fields');
    if (password.length < minPasswordLength) return displayError(translateWith('The password must be at least ${0} characters long', minPasswordLength));
    if (password !== String($('registerConfirm').value)) return displayError('Passwords do not match');
    try {
        const response = await fetch('/api/users/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
            body: JSON.stringify({ name, handle, password }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) return displayError(data.error || 'An error occurred');
        signedIn(data.handle);
        redirectToHome();
    } catch (error) {
        console.error('Error registering:', error);
        displayError(String(error));
    }
}

/** The providers' buttons and the way to the register form, as the server offers them. */
function configureOtherLogins(options) {
    const providers = Array.isArray(options?.providers) ? options.providers : [];
    for (const provider of providers) {
        const button = document.createElement('div');
        button.className = 'menu_button oauthButton';
        button.dataset.provider = provider.id;
        button.textContent = translateWith('Sign in with ${0}', provider.name);
        button.addEventListener('click', () => {
            window.location.href = `/api/users/oauth/${encodeURIComponent(provider.id)}`;
        });
        $('oauthButtons').append(button);
    }
    show('oauthButtons', providers.length > 0);
    show('showRegister', !!options?.registration);
    show('otherLoginBlock', providers.length > 0 || !!options?.registration);
    if (!options?.registration) return;
    minPasswordLength = Number(options.minPasswordLength) || 0;
    if (minPasswordLength) $('registerPassword').placeholder = translateWith('Password (at least ${0} characters)', minPasswordLength);
    $('showRegister').addEventListener('click', () => showRegister(true));
    $('cancelRegister').addEventListener('click', () => showRegister(false));
    $('registerButton').addEventListener('click', () => void performRegister());
    $('registerName').addEventListener('input', onRegisterNameInput);
    $('registerHandle').addEventListener('input', () => {
        handleTyped = String($('registerHandle').value) !== '';
    });
}

(async function () {
    // on this page nobody is signed in: the service worker keeps no user's pictures meanwhile
    tellWorker(null);
    // the token, the list, the other ways in and the strings at once: each is a round trip over a remote link
    const [token, userList, options] = await Promise.all([getCsrfToken().catch(() => ''), getUserList(), getSignInOptions(), loadStrings()]);
    csrfToken = token;
    applyLocale();

    if (discreetLogin) {
        configureDiscreetLogin();
    } else {
        configureNormalLogin(userList ?? []);
    }
    configureOtherLogins(options);
    showOAuthOutcome();
    document.getElementById('shadow_popup').style.opacity = '';
    $('cancelRecovery').addEventListener('click', onCancelRecoveryClick);
    document.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter' && document.activeElement.tagName === 'INPUT') {
            if (registering) {
                $('registerButton').click();
            } else if (isShown('passwordRecoveryBlock')) {
                $('sendRecovery').click();
            } else {
                $('loginButton').click();
            }
        }
    });
})();
