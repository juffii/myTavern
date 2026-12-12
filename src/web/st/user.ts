// @ts-nocheck
/**
 * ST public/scripts/user.js: the signed-in user for extensions (currentUser, accountsEnabled, isAdmin,
 * getCurrentUserHandle, setUserControls), the Account popup (templates/userProfile.html), the Admin Panel
 * (templates/admin.html), logging out and keeping the session alive, ported but for its imports and these:
 *
 * - the user comes from the bootstrap's `account` (no request before the first screen); the full record
 *   (/api/users/me, with the avatar) is read after the app is ready, as ST reads it at startup;
 * - the buttons (#account_button, #admin_button, #logout_button) are drawn by the User Settings panel only with
 *   accounts on, so their handlers are delegated;
 * - myTavern has no image cropper: a new avatar is the picture as chosen, made at most 512 px on its longer side;
 * - myTavern keeps no settings snapshots, so the Account popup leaves that button out;
 * - the toasts' texts go through the locale (ST shows them in English);
 * - logging out first saves what the page has not saved yet, and tells the other tabs and the service worker.
 *
 * myTavern's additions: the storage a user uses and its quota (the Account popup, each row of the Admin Panel, where
 * an admin changes a user's quota), linking and unlinking GitHub and Discord in the Account popup, and the Admin
 * Panel's "Sign-in & limits" tab (registration, the default quota, the providers: server/users.ts SignInSettings).
 */
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from './popup';
import { canViewSecrets } from './secrets';
import { renderTemplateAsync } from './templates';
import { createThumbnail, ensureImageFormatSupported, getBase64Async } from './util';
import { eventSource, event_types } from './bus';
import { t } from '../i18n';
import { USER_HINT_KEY, tellServiceWorker, toLogin, updateAccount } from '../account';

const toastr = window.toastr;
/** ST script.js getRequestHeaders (myTavern takes no CSRF token: its origin check stands in for it) */
function getRequestHeaders({ omitContentType = false } = {}) {
    return omitContentType ? { 'X-CSRF-Token': 'disabled' } : { 'Content-Type': 'application/json', 'X-CSRF-Token': 'disabled' };
}

/**
 * @type {import('../../src/users.js').UserViewModel} Logged in user
 */
export let currentUser = null;
export let accountsEnabled = false;

// Extend the session every 10 minutes
const SESSION_EXTEND_INTERVAL = 10 * 60 * 1000;
/** the longer side of an avatar picture (ST crops it; myTavern only makes it smaller) */
const AVATAR_SIZE = 512;

/**
 * The bootstrap's account (store.ts boot): what ST's setUserControls(enable_accounts) sets up at startup, without
 * asking the server before the first screen.
 * @param {{ enabled: boolean, handle: string, name: string, admin: boolean } | undefined} account
 */
export function initUserControls(account) {
    accountsEnabled = !!account?.enabled;
    if (!accountsEnabled) {
        return;
    }

    currentUser = { handle: account.handle, name: account.name, admin: !!account.admin, avatar: '', password: false, created: 0 };
    $(document).on('click', '#logout_button', () => {
        logout();
    });
    $(document).on('click', '#admin_button', () => {
        openAdminPanel();
    });
    $(document).on('click', '#account_button', () => {
        openUserProfile();
    });
    // the rest of the record (avatar, password, created), once the app's own startup requests are done
    eventSource.once(event_types.APP_READY, () => void getCurrentUser());
    // back from linking a provider (server/oauth.ts): the outcome, once
    eventSource.once(event_types.APP_READY, showOAuthOutcome);
    setInterval(async () => {
        if (currentUser) {
            await extendUserSession();
        }
    }, SESSION_EXTEND_INTERVAL);
}

/**
 * Enable or disable user account controls in the UI.
 * @param {boolean} isEnabled User account controls enabled
 * @returns {Promise<void>}
 */
export async function setUserControls(isEnabled) {
    accountsEnabled = isEnabled;

    if (!isEnabled) {
        $('#logout_button').hide();
        $('#admin_button').hide();
        return;
    }

    $('#logout_button').show();
    await getCurrentUser();
}

/**
 * Check if the current user is an admin.
 * @returns {boolean} True if the current user is an admin
 */
export function isAdmin() {
    if (!accountsEnabled) {
        return true;
    }

    if (!currentUser) {
        return false;
    }

    return Boolean(currentUser.admin);
}

/**
 * Gets the handle string of the current user.
 * @returns {string} User handle
 */
export function getCurrentUserHandle() {
    return currentUser?.handle || 'default-user';
}

/**
 * Get the current user.
 * @param {boolean} [withUsage] also measure the storage it uses (the Account popup; the startup read does not walk its folder)
 * @returns {Promise<void>}
 */
async function getCurrentUser(withUsage = false) {
    try {
        const response = await fetch(withUsage ? '/api/users/me?usage=1' : '/api/users/me', {
            headers: getRequestHeaders(),
        });

        if (!response.ok) {
            throw new Error('Failed to get current user');
        }

        currentUser = await response.json();
        // the panels that show the account (the Admin Panel button: a promotion counts from now)
        updateAccount({ name: currentUser.name, admin: Boolean(currentUser.admin) });
        $('#admin_button').toggle(accountsEnabled && isAdmin());
    } catch (error) {
        console.error('Error getting current user:', error);
    }
}

/**
 * Get a list of all users.
 * @returns {Promise<import('../../src/users.js').UserViewModel[]>} Users
 */
async function getUsers() {
    try {
        const response = await fetch('/api/users/get', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
        });

        if (!response.ok) {
            throw new Error('Failed to get users');
        }

        return response.json();
    } catch (error) {
        console.error('Error getting users:', error);
    }
}

/**
 * Enable a user account.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 * @returns {Promise<void>}
 */
async function enableUser(handle, callback) {
    try {
        const response = await fetch('/api/users/enable', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to enable user'));
            throw new Error('Failed to enable user');
        }

        callback();
    } catch (error) {
        console.error('Error enabling user:', error);
    }
}

async function disableUser(handle, callback) {
    try {
        const response = await fetch('/api/users/disable', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(t(data?.error || 'Unknown error'), t('Failed to disable user'));
            throw new Error('Failed to disable user');
        }

        callback();
    } catch (error) {
        console.error('Error disabling user:', error);
    }
}

/**
 * Promote a user to admin.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 * @returns {Promise<void>}
 */
async function promoteUser(handle, callback) {
    try {
        const response = await fetch('/api/users/promote', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to promote user'));
            throw new Error('Failed to promote user');
        }

        callback();
    } catch (error) {
        console.error('Error promoting user:', error);
    }
}

/**
 * Demote a user from admin.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 */
async function demoteUser(handle, callback) {
    try {
        const response = await fetch('/api/users/demote', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to demote user'));
            throw new Error('Failed to demote user');
        }

        callback();
    } catch (error) {
        console.error('Error demoting user:', error);
    }
}

/**
 * Create a new user.
 * @param {HTMLFormElement} form Form element
 */
async function createUser(form, callback) {
    const errors = [];
    const formData = new FormData(form);

    if (!formData.get('handle')) {
        errors.push(t('Handle is required'));
    }

    if (formData.get('password') !== formData.get('confirm')) {
        errors.push(t('Passwords do not match'));
    }

    if (errors.length) {
        toastr.error(errors.join(', '), t('Failed to create user'));
        return;
    }

    const body = {};
    formData.forEach(function (value, key) {
        if (key === 'confirm') {
            return;
        }
        if (key.startsWith('_')) {
            key = key.substring(1);
        }
        body[key] = value;
    });

    try {
        const response = await fetch('/api/users/create', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(body),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to create user'));
            throw new Error('Failed to create user');
        }

        form.reset();
        callback();
    } catch (error) {
        console.error('Error creating user:', error);
    }
}

/**
 * Backup a user's data.
 * @param {string} handle Handle of the user to backup
 * @param {function} callback Success callback
 * @returns {Promise<void>}
 */
async function backupUserData(handle, callback) {
    try {
        toastr.info(t('Please wait for the download to start.'), t('Backup Requested'));
        const response = await fetch('/api/users/backup', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to backup user data'));
            throw new Error('Failed to backup user data');
        }

        const includesSecrets = await canViewSecrets();
        if (includesSecrets === false) {
            toastr.warning(t('The backup will not include secrets due to a server configuration.'), t('Secrets Not Included'));
        }

        const blob = await response.blob();
        const header = response.headers.get('Content-Disposition');
        const parts = header.split(';');
        const filename = parts[1].split('=')[1].replaceAll('"', '');
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        callback();
    } catch (error) {
        console.error('Error backing up user data:', error);
    }
}

/**
 * Shows a popup to change a user's password.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 */
async function changePassword(handle, callback) {
    try {
        const template = $(await renderTemplateAsync('changePassword'));
        template.find('.currentPasswordBlock').toggle(!isAdmin());
        let newPassword = '';
        let confirmPassword = '';
        let oldPassword = '';
        template.find('input[name="current"]').on('input', function () {
            oldPassword = String($(this).val());
        });
        template.find('input[name="password"]').on('input', function () {
            newPassword = String($(this).val());
        });
        template.find('input[name="confirm"]').on('input', function () {
            confirmPassword = String($(this).val());
        });
        const result = await callGenericPopup(template, POPUP_TYPE.CONFIRM, '', { okButton: t('Change'), cancelButton: t('Cancel'), wide: false, large: false });
        if (result === POPUP_RESULT.CANCELLED || result === POPUP_RESULT.NEGATIVE) {
            throw new Error('Change password cancelled');
        }

        if (newPassword !== confirmPassword) {
            toastr.error(t('Passwords do not match'), t('Failed to change password'));
            throw new Error('Passwords do not match');
        }

        const response = await fetch('/api/users/change-password', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle, newPassword, oldPassword }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to change password'));
            throw new Error('Failed to change password');
        }

        toastr.success(t('Password changed successfully'), t('Password Changed'));
        callback();
    } catch (error) {
        console.error('Error changing password:', error);
    }
}

/**
 * Delete a user.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 */
async function deleteUser(handle, callback) {
    try {
        if (handle === currentUser.handle) {
            toastr.error(t('Cannot delete yourself'), t('Failed to delete user'));
            throw new Error('Cannot delete yourself');
        }

        let purge = false;
        let confirmHandle = '';

        const template = $(await renderTemplateAsync('deleteUser'));
        template.find('#deleteUserName').text(handle);
        template.find('input[name="deleteUserData"]').on('input', function () {
            purge = $(this).is(':checked');
        });
        template.find('input[name="deleteUserHandle"]').on('input', function () {
            confirmHandle = String($(this).val());
        });

        const result = await callGenericPopup(template, POPUP_TYPE.CONFIRM, '', { okButton: t('Delete'), cancelButton: t('Cancel'), wide: false, large: false });

        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            throw new Error('Delete user cancelled');
        }

        if (handle !== confirmHandle) {
            toastr.error(t('Handles do not match'), t('Failed to delete user'));
            throw new Error('Handles do not match');
        }

        const response = await fetch('/api/users/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle, purge }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to delete user'));
            throw new Error('Failed to delete user');
        }

        toastr.success(t('User deleted successfully'), t('User Deleted'));
        callback();
    } catch (error) {
        console.error('Error deleting user:', error);
    }
}

/**
 * Reset a user's settings.
 * @param {string} handle User handle
 * @param {function} callback Success callback
 */
async function resetSettings(handle, callback) {
    try {
        let password = '';
        const template = $(await renderTemplateAsync('resetSettings'));
        template.find('input[name="password"]').on('input', function () {
            password = String($(this).val());
        });
        const result = await callGenericPopup(template, POPUP_TYPE.CONFIRM, '', { okButton: t('Reset'), cancelButton: t('Cancel'), wide: false, large: false });

        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            throw new Error('Reset settings cancelled');
        }

        // what the page still has to save goes first: written after the reset, it would undo it
        await savePending();
        const response = await fetch('/api/users/reset-settings', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle, password }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to reset settings'));
            throw new Error('Failed to reset settings');
        }

        toastr.success(t('Settings reset successfully'), t('Settings Reset'));
        callback();
    } catch (error) {
        console.error('Error resetting settings:', error);
    }
}

/**
 * Change a user's display name.
 * @param {string} handle User handle
 * @param {string} name Current name
 * @param {function} callback Success callback
 */
async function changeName(handle, name, callback) {
    try {
        const template = $(await renderTemplateAsync('changeName'));
        const result = await callGenericPopup(template, POPUP_TYPE.INPUT, name, { okButton: t('Change'), cancelButton: t('Cancel'), wide: false, large: false });

        if (!result) {
            throw new Error('Change name cancelled');
        }

        name = String(result);

        const response = await fetch('/api/users/change-name', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle, name }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to change name'));
            throw new Error('Failed to change name');
        }

        toastr.success(t('Name changed successfully'), t('Name Changed'));
        callback();
    } catch (error) {
        console.error('Error changing name:', error);
    }
}

/**
 * Reset everything to default.
 * @param {function} callback Success callback
 */
async function resetEverything(callback) {
    try {
        const step1Response = await fetch('/api/users/reset-step1', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
        });

        if (!step1Response.ok) {
            const data = await step1Response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to reset'));
            throw new Error('Failed to reset everything');
        }

        let password = '';
        let code = '';

        const template = $(await renderTemplateAsync('userReset'));
        template.find('input[name="password"]').on('input', function () {
            password = String($(this).val());
        });
        template.find('input[name="code"]').on('input', function () {
            code = String($(this).val());
        });
        const confirm = await callGenericPopup(
            template,
            POPUP_TYPE.CONFIRM,
            '',
            { okButton: t('Reset'), cancelButton: t('Cancel'), wide: false, large: false },
        );

        if (confirm !== POPUP_RESULT.AFFIRMATIVE) {
            throw new Error('Reset everything cancelled');
        }

        await savePending();
        const step2Response = await fetch('/api/users/reset-step2', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ password, code }),
        });

        if (!step2Response.ok) {
            const data = await step2Response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to reset'));
            throw new Error('Failed to reset everything');
        }

        toastr.success(t('Everything reset successfully'), t('Reset Everything'));
        callback();
    } catch (error) {
        console.error('Error resetting everything:', error);
    }
}

const MB = 1024 * 1024;
/** Megabytes as the quota text shows them: one decimal. */
const megabytes = bytes => Number((Number(bytes || 0) / MB).toFixed(1));

/**
 * A user's storage line: "12.3 MB of 100 MB" with a quota, "12.3 MB (no limit)" without, "–" when it was not
 * measured yet.
 * @param {number | null | undefined} usage bytes
 * @param {number | undefined} quota bytes, 0 for none
 */
function formatStorage(usage, quota) {
    if (usage === null || usage === undefined) return '–';
    return quota ? t`${megabytes(usage)} MB of ${megabytes(quota)} MB` : t`${megabytes(usage)} MB (no limit)`;
}

/**
 * The Account popup's providers: each one the admin turned on, or the user linked, with Link or Unlink. Linking is
 * the provider's sign-in, which comes back to the app (showOAuthOutcome).
 */
function renderProviderLinks(template) {
    const list = template.find('.userProviderList').empty();
    const providers = (currentUser.oauth ?? []).filter(p => p.enabled || p.linked);
    template.find('.userSignInBlock').toggle(accountsEnabled && providers.length > 0);
    for (const provider of providers) {
        const row = $('<div class="flex-container alignItemsCenter flexGap10"></div>').attr('data-provider', provider.id);
        row.append($('<span></span>').text(provider.linked ? t`${provider.name}: linked as ${provider.linked}` : t`${provider.name}: not linked`));
        if (provider.linked) {
            row.append($('<div class="userUnlinkButton menu_button menu_button_icon"><i class="fa-fw fa-solid fa-link-slash"></i><span></span></div>')
                .find('span').text(t('Unlink')).end()
                .on('click', () => unlinkProvider(provider, template)));
        } else if (provider.enabled) {
            row.append($('<div class="userLinkButton menu_button menu_button_icon"><i class="fa-fw fa-solid fa-link"></i><span></span></div>')
                .find('span').text(t`Link ${provider.name}`).end()
                .on('click', async () => {
                    // the page is left for the provider's: what it has not saved goes first
                    await savePending();
                    location.href = `/api/users/oauth/${encodeURIComponent(provider.id)}?intent=link`;
                }));
        }
        list.append(row);
    }
}

async function unlinkProvider(provider, template) {
    try {
        const response = await fetch('/api/users/oauth/unlink', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ provider: provider.id }),
        });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            toastr.error(t(data.error || 'Unknown error'), t`Could not unlink ${provider.name}`);
            return;
        }
        await getCurrentUser();
        renderProviderLinks(template);
    } catch (error) {
        console.error('Error unlinking:', error);
    }
}

/** What the return from linking a provider (?oauth=<code>, server/oauth.ts) says; the address loses the code. */
const OAUTH_OUTCOMES = {
    linked: 'The account is linked. You can sign in with it from now on.',
    taken: 'That account is already linked to another user here.',
    guild: 'Your Discord account is not in a server, or does not have a role, that this site admits.',
    denied: 'The sign-in was cancelled.',
    state: 'The sign-in took too long or was started in another browser. Try again.',
    'provider-off': 'This way of signing in is not available.',
    failed: 'Signing in with the provider failed. Try again later, or ask your admin.',
};
function showOAuthOutcome() {
    const url = new URL(location.href);
    const code = url.searchParams.get('oauth');
    if (!code) return;
    url.searchParams.delete('oauth');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    if (code === 'linked') toastr.success(t(OAUTH_OUTCOMES.linked));
    else toastr.error(t(OAUTH_OUTCOMES[code] ?? OAUTH_OUTCOMES.failed));
}

async function openUserProfile() {
    await getCurrentUser(true);
    const template = $(await renderTemplateAsync('userProfile'));
    template.find('.userName').text(currentUser.name);
    template.find('.userHandle').text(currentUser.handle);
    template.find('.avatar img').attr('src', currentUser.avatar);
    template.find('.userRole').text(currentUser.admin ? t('Admin') : t('User'));
    template.find('.userCreated').text(new Date(currentUser.created).toLocaleString());
    template.find('.hasPassword').toggle(currentUser.password);
    template.find('.noPassword').toggle(!currentUser.password);
    template.find('.userStorage').text(formatStorage(currentUser.usage, currentUser.quota));
    renderProviderLinks(template);
    // myTavern keeps no settings snapshots
    template.find('.userSettingsSnapshotsButton').remove();
    template.find('.userChangeNameButton').on('click', async () => changeName(currentUser.handle, currentUser.name, async () => {
        await getCurrentUser();
        template.find('.userName').text(currentUser.name);
    }));
    template.find('.userChangePasswordButton').on('click', () => changePassword(currentUser.handle, async () => {
        await getCurrentUser();
        template.find('.hasPassword').toggle(currentUser.password);
        template.find('.noPassword').toggle(!currentUser.password);
        // a password makes an account a provider made an ordinary one: its last link may go now
        renderProviderLinks(template);
    }));
    template.find('.userBackupButton').on('click', function () {
        $(this).addClass('disabled');
        backupUserData(currentUser.handle, () => {
            $(this).removeClass('disabled');
        });
    });
    template.find('.userResetSettingsButton').on('click', () => resetSettings(currentUser.handle, () => location.reload()));
    template.find('.userResetAllButton').on('click', () => resetEverything(() => location.reload()));
    template.find('.userAvatarChange').on('click', () => template.find('.avatarUpload').trigger('click'));
    template.find('.avatarUpload').on('change', async function () {
        if (!(this instanceof HTMLInputElement)) {
            return;
        }

        const file = this.files[0];
        if (!file) {
            return;
        }

        await cropAndUploadAvatar(currentUser.handle, file);
        await getCurrentUser();
        template.find('.avatar img').attr('src', currentUser.avatar);
    });
    template.find('.userAvatarRemove').on('click', async function () {
        await changeAvatar(currentUser.handle, '');
        await getCurrentUser();
        template.find('.avatar img').attr('src', currentUser.avatar);
    });

    if (!accountsEnabled) {
        template.find('[data-require-accounts]').hide();
        template.find('.accountsDisabledHint').show();
    }

    const popupOptions = {
        okButton: t('Close'),
        wide: false,
        large: false,
        allowVerticalScrolling: true,
        allowHorizontalScrolling: false,
    };
    callGenericPopup(template, POPUP_TYPE.TEXT, '', popupOptions);
}

/**
 * ST crops the avatar in a popup; myTavern has no cropper: the picture as chosen, at most AVATAR_SIZE on its
 * longer side (the login page lists every user's avatar, so a photo of several MB would come with it).
 * @param {string} handle User handle
 * @param {File} file Avatar file
 * @returns {Promise<string>}
 */
async function cropAndUploadAvatar(handle, file) {
    const dataUrl = await getBase64Async(await ensureImageFormatSupported(file));
    const croppedImage = await createThumbnail(dataUrl, AVATAR_SIZE, AVATAR_SIZE).catch(() => null);
    if (!croppedImage) {
        toastr.error(t('Failed to load the image.'), t('Failed to change avatar'));
        return;
    }

    await changeAvatar(handle, String(croppedImage));

    return String(croppedImage);
}

/**
 * Change the avatar of the user.
 * @param {string} handle User handle
 * @param {string} avatar File to upload or base64 string
 * @returns {Promise<void>} Avatar URL
 */
async function changeAvatar(handle, avatar) {
    try {
        const response = await fetch('/api/users/change-avatar', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar, handle }),
        });

        if (!response.ok) {
            const data = await response.json();
            toastr.error(t(data.error || 'Unknown error'), t('Failed to change avatar'));
            return;
        }
    } catch (error) {
        console.error('Error changing avatar:', error);
    }
}

const PROVIDER_NAMES = { github: 'GitHub', discord: 'Discord' };

/**
 * An admin sets a user's own quota in MB: empty is the default again (users who are not admins have it, admins
 * none), 0 no limit.
 */
async function changeQuota(user, callback) {
    const result = await callGenericPopup(
        t`Storage quota of ${user.handle} in MB. Empty: the default for users who are not admins (admins have none); 0: no limit.`,
        POPUP_TYPE.INPUT,
        user.quotaMb === null || user.quotaMb === undefined ? '' : String(user.quotaMb),
        { okButton: t('Save'), cancelButton: t('Cancel'), wide: false, large: false },
    );
    if (typeof result !== 'string') return;
    const text = result.trim();
    if (text && !(Number(text) >= 0)) {
        toastr.error(t('Enter a number of megabytes, 0 or more.'), t('Failed to change the quota'));
        return;
    }
    try {
        const response = await fetch('/api/users/admin/set-quota', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ handle: user.handle, quotaMb: text === '' ? null : Number(text) }),
        });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            toastr.error(t(data.error || 'Unknown error'), t('Failed to change the quota'));
            return;
        }
        callback();
    } catch (error) {
        console.error('Error changing the quota:', error);
    }
}

/** The "Sign-in & limits" form's fields by name ("github.clientId" is settings.github.clientId). */
function settingsFields(template) {
    return template.find('.signInSettingsForm [name]').toArray();
}

/** The sign-in settings into the form; a saved client secret shows as set, never as its text. */
function fillSignInSettings(template, settings) {
    for (const field of settingsFields(template)) {
        const [group, key] = field.name.includes('.') ? field.name.split('.') : [null, field.name];
        const value = group ? settings[group]?.[key] : settings[key];
        if (field.type === 'checkbox') field.checked = !!value;
        else if (key === 'clientSecret') {
            field.value = '';
            field.placeholder = settings[group]?.hasClientSecret ? t('Saved. Type a new one to replace it.') : t('Not set');
        } else field.value = Array.isArray(value) ? value.join(', ') : String(value ?? '');
    }
    // the address the provider sends users back to, as this admin reaches the server
    template.find('.signInProvider').each(function () {
        $(this).find('.oauthCallbackUrl').val(`${location.origin}/api/users/oauth/callback/${$(this).data('provider')}`);
    });
}

async function loadSignInSettings(template) {
    try {
        const response = await fetch('/api/users/admin/get-settings', { method: 'POST', headers: getRequestHeaders() });
        if (!response.ok) throw new Error(`${response.status}`);
        fillSignInSettings(template, await response.json());
    } catch (error) {
        console.error('Error loading the sign-in settings:', error);
        toastr.error(t('Could not load the sign-in settings.'));
    }
}

async function saveSignInSettings(template) {
    const settings = { github: {}, discord: {} };
    for (const field of settingsFields(template)) {
        const [group, key] = field.name.includes('.') ? field.name.split('.') : [null, field.name];
        let value = field.type === 'checkbox' ? field.checked : field.type === 'number' ? Number(field.value) : field.value;
        // an empty secret field keeps the saved secret
        if (key === 'clientSecret' && !value) continue;
        if (key === 'allowedGuildIds' || key === 'requiredRoleIds') value = String(value).split(/[\s,]+/).filter(Boolean);
        if (group) settings[group][key] = value;
        else settings[key] = value;
    }
    try {
        const response = await fetch('/api/users/admin/save-settings', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(settings),
        });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            toastr.error(t(data.error || 'Unknown error'), t('Could not save the sign-in settings.'));
            return;
        }
        fillSignInSettings(template, await response.json());
        toastr.success(t('Sign-in settings saved.'));
    } catch (error) {
        console.error('Error saving the sign-in settings:', error);
    }
}

async function openAdminPanel() {
    async function renderUsers() {
        const users = await getUsers();
        template.find('.usersList').empty();
        for (const user of users) {
            const userBlock = template.find('.userAccountTemplate .userAccount').clone();
            userBlock.find('.userName').text(user.name);
            userBlock.find('.userHandle').text(user.handle);
            userBlock.find('.userStatus').text(user.enabled ? t('Enabled') : t('Disabled'));
            userBlock.find('.userRole').text(user.admin ? t('Admin') : t('User'));
            userBlock.find('.avatar img').attr('src', user.avatar);
            // an account a provider made has no password, and is entered through the provider only
            userBlock.find('.hasPassword').toggle(user.password);
            userBlock.find('.noPassword').toggle(!user.password && !user.providerOnly);
            userBlock.find('.providerOnly').toggle(!user.password && !!user.providerOnly);
            userBlock.find('.userCreated').text(new Date(user.created).toLocaleString());
            userBlock.find('.userStorage').text(formatStorage(user.usage, user.quota));
            userBlock.find('.userProvidersLine').toggle(!!user.providers?.length);
            userBlock.find('.userProviders').text((user.providers ?? []).map(p => PROVIDER_NAMES[p] ?? p).join(', '));
            userBlock.find('.userQuotaButton').on('click', () => changeQuota(user, renderUsers));
            userBlock.find('.userEnableButton').toggle(!user.enabled).on('click', () => enableUser(user.handle, renderUsers));
            userBlock.find('.userDisableButton').toggle(user.enabled).on('click', () => disableUser(user.handle, renderUsers));
            userBlock.find('.userPromoteButton').toggle(!user.admin).on('click', () => promoteUser(user.handle, renderUsers));
            userBlock.find('.userDemoteButton').toggle(user.admin).on('click', () => demoteUser(user.handle, renderUsers));
            userBlock.find('.userChangePasswordButton').on('click', () => changePassword(user.handle, renderUsers));
            userBlock.find('.userDelete').on('click', () => deleteUser(user.handle, renderUsers));
            userBlock.find('.userChangeNameButton').on('click', async () => changeName(user.handle, user.name, renderUsers));
            userBlock.find('.userBackupButton').on('click', function () {
                $(this).addClass('disabled').off('click');
                backupUserData(user.handle, renderUsers);
            });
            userBlock.find('.userAvatarChange').on('click', () => userBlock.find('.avatarUpload').trigger('click'));
            userBlock.find('.avatarUpload').on('change', async function () {
                if (!(this instanceof HTMLInputElement)) {
                    return;
                }

                const file = this.files[0];
                if (!file) {
                    return;
                }

                await cropAndUploadAvatar(user.handle, file);
                renderUsers();
            });
            userBlock.find('.userAvatarRemove').on('click', async function () {
                await changeAvatar(user.handle, '');
                renderUsers();
            });
            template.find('.usersList').append(userBlock);
        }
    }

    const template = $(await renderTemplateAsync('admin'));

    template.find('.adminNav > button').on('click', function () {
        const target = String($(this).data('target-tab'));
        template.find('.navTab').each(function () {
            $(this).toggle(this.classList.contains(target));
        });
    });
    // the sign-in settings are read when their tab is first opened: most visits to the panel never need them
    template.find('.signInSettingsButton').one('click', () => void loadSignInSettings(template));
    template.find('.signInSettingsForm').on('submit', function (event) {
        event.preventDefault();
        void saveSignInSettings(template);
    });

    template.find('.createUserDisplayName').on('input', async function () {
        const slug = await slugify(String($(this).val()));
        template.find('.createUserHandle').val(slug);
    });

    template.find('.userCreateForm').on('submit', function (event) {
        if (!(event.target instanceof HTMLFormElement)) {
            return;
        }

        event.preventDefault();
        createUser(event.target, () => {
            template.find('.manageUsersButton').trigger('click');
            renderUsers();
        });
    });

    callGenericPopup(template, POPUP_TYPE.TEXT, '', { okButton: t('Close'), wide: false, large: false, allowVerticalScrolling: true, allowHorizontalScrolling: false });
    renderUsers();
}

/** What the page has not saved yet (a settings change waits a moment before it is written). */
async function savePending() {
    try {
        const { persistSettings } = await import('../store');
        await persistSettings();
    } catch (error) {
        console.warn('Could not save the settings first', error);
    }
}

/**
 * Log out the current user.
 * @returns {Promise<void>}
 */
async function logout() {
    // after the logout nothing could be saved any more
    await savePending();
    await fetch('/api/users/logout', {
        method: 'POST',
        headers: getRequestHeaders({ omitContentType: true }),
    });

    // the other tabs of this user load again (to the login page), and the service worker keeps nobody's pictures
    try { localStorage.removeItem(USER_HINT_KEY); } catch { /* storage unavailable */ }
    tellServiceWorker({ enabled: true, handle: null });

    // On an explicit logout stop auto login
    // to allow user to change username even
    // when auto auth (such as authelia or basic)
    // would be valid
    const urlParams = new URLSearchParams(window.location.search);
    urlParams.set('noauto', 'true');

    toLogin(`?${urlParams.toString()}`);
}

/**
 * Runs a text through the slugify API endpoint.
 * @param {string} text Text to slugify
 * @returns {Promise<string>} Slugified text
 */
async function slugify(text) {
    try {
        const response = await fetch('/api/users/slugify', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ text }),
        });

        if (!response.ok) {
            throw new Error('Failed to slugify text');
        }

        return response.text();
    } catch (error) {
        console.error('Error slugifying text:', error);
        return text;
    }
}

/**
 * Pings the server to extend the user session.
 */
async function extendUserSession() {
    try {
        const response = await fetch('/api/ping?extend=1', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
        });

        if (!response.ok) {
            throw new Error('Ping did not succeed', { cause: response.status });
        }
    } catch (error) {
        console.error('Failed to extend user session', error);
    }
}
