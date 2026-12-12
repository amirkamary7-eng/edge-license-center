import {
  BRAND_NAME,
  BRAND_OWNER,
  FIXED_PLANS,
  PAYMENT_NETWORK,
  TELEGRAM_BOT_HANDLE,
} from '../../../shared/constants';
import { escapeTelegramHtml, html, trustedHtml } from './htmlEscape';
import type { BotLocale } from './types';

export const OFFICIAL_CHANNEL_HANDLE = '@AMIR_BTC_2024' as const;
export const OFFICIAL_CHANNEL_URL = 'https://t.me/AMIR_BTC_2024' as const;

export interface BotTranslationVarsMap {
  'onboarding.prompt': { firstName: string };
  'onboarding.buttonFa': Record<string, never>;
  'onboarding.buttonEn': Record<string, never>;
  'language.savedToast': Record<string, never>;
  'language.menuTitle': { currentLanguageLabel: string };
  'language.currentLabelFa': Record<string, never>;
  'language.currentLabelEn': Record<string, never>;
  'menu.welcome': { firstName: string };
  'menu.btnOpenMiniApp': Record<string, never>;
  'menu.btnPlans': Record<string, never>;
  'menu.btnStatus': Record<string, never>;
  'menu.btnSupport': Record<string, never>;
  'menu.btnLanguage': Record<string, never>;
  'menu.btnHelp': Record<string, never>;
  'menu.btnBackHome': Record<string, never>;
  'menu.btnOpenPlansApp': Record<string, never>;
  'menu.btnOpenStatusApp': Record<string, never>;
  'menu.btnOpenSupportApp': Record<string, never>;
  'menu.btnOpenTrialApp': Record<string, never>;
  'menu.btnOpenPairingApp': Record<string, never>;
  'menu.btnOpenOrderApp': Record<string, never>;
  'menu.btnOfficialChannel': Record<string, never>;
  'help.body': Record<string, never>;
  'terms.body': Record<string, never>;
  'privacy.body': Record<string, never>;
  'commercial.plansHandoff': Record<string, never>;
  'commercial.statusHandoff': Record<string, never>;
  'commercial.writeHandoff': Record<string, never>;
  'commercial.supportHandoff': Record<string, never>;
  'commercial.adminUnavailable': Record<string, never>;
  'deeplink.trialReady': Record<string, never>;
  'deeplink.pairingReady': Record<string, never>;
  'deeplink.planReady': { planCode: string };
  'deeplink.orderReady': { orderCode: string };
  'deeplink.supportReady': Record<string, never>;
  'deeplink.invalid': Record<string, never>;
  'error.unknownCommand': { firstName: string };
  'error.malformedInput': Record<string, never>;
  'error.callbackActorMismatch': Record<string, never>;
  'error.callbackActorMismatchToast': Record<string, never>;
  'error.invalidCallback': Record<string, never>;
  'error.invalidCallbackToast': Record<string, never>;
  'maintenance.notice': { notice: string };
  'maintenance.defaultNotice': Record<string, never>;
  'gate.requiredBody': { firstName: string };
  'gate.stillNotMemberBody': { firstName: string };
  'gate.unavailableBody': { firstName: string };
  'gate.btnJoinChannel': Record<string, never>;
  'gate.btnVerify': Record<string, never>;
  'gate.btnRetryVerify': Record<string, never>;
  'gate.verifySuccessToast': Record<string, never>;
  'gate.stillNotMemberToast': Record<string, never>;
  'gate.unavailableToast': Record<string, never>;
}

export type BotTranslationKey = keyof BotTranslationVarsMap;

type TranslationRenderer<V> = (vars: V) => string;

type LocaleCatalog = {
  [K in BotTranslationKey]: TranslationRenderer<BotTranslationVarsMap[K]>;
};

const PLANS_BULLETS_FA = FIXED_PLANS.map(
  (p) =>
    `• <b>${escapeTelegramHtml(p.nameFa)}</b> (<code>${escapeTelegramHtml(p.code)}</code>) — <code>$${p.priceUsd.toFixed(2)} USDC</code>`
).join('\n');

const PLANS_BULLETS_EN = FIXED_PLANS.map(
  (p) =>
    `• <b>${escapeTelegramHtml(p.nameEn)}</b> (<code>${escapeTelegramHtml(p.code)}</code>) — <code>$${p.priceUsd.toFixed(2)} USDC</code>`
).join('\n');

const EN_CATALOG: LocaleCatalog = {
  'onboarding.prompt': ({ firstName }) =>
    html`${trustedHtml('<b>')}${BRAND_NAME} by ${BRAND_OWNER}${trustedHtml('</b>')}
${trustedHtml('<code>')}${TELEGRAM_BOT_HANDLE}${trustedHtml('</code>')}

Welcome, ${firstName}!
Please select your preferred language to continue:

خوش آمدید ${firstName}!
لطفاً برای ادامه، زبان مورد نظر خود را انتخاب کنید:`,
  'onboarding.buttonFa': () => '🇮🇷 فارسی',
  'onboarding.buttonEn': () => '🇬🇧 English',
  'language.savedToast': () => 'English language saved.',
  'language.currentLabelFa': () => '🇮🇷 فارسی (Persian)',
  'language.currentLabelEn': () => '🇬🇧 English',
  'language.menuTitle': ({ currentLanguageLabel }) =>
    html`${trustedHtml('<b>')}Language Settings${trustedHtml('</b>')}

Current language: ${trustedHtml('<b>')}${currentLanguageLabel}${trustedHtml('</b>')}

Choose your preferred language for ${BRAND_NAME} bot:`,
  'menu.welcome': ({ firstName }) =>
    html`${trustedHtml('<b>')}${BRAND_NAME} by ${BRAND_OWNER}${trustedHtml('</b>')}
${trustedHtml('<code>')}${TELEGRAM_BOT_HANDLE}${trustedHtml('</code>')}

Hello ${firstName}. Welcome to the official EDGE portal.
Manage subscriptions, device bindings, trial activation, and support directly in the EDGE Mini App.

• Payment Network: ${trustedHtml('<b>')}${PAYMENT_NETWORK.name}${trustedHtml('</b>')}
• Settlement Asset: ${trustedHtml('<b>')}Native ${PAYMENT_NETWORK.currencySymbol}${trustedHtml('</b>')}
• Official Channel: ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')}`,
  'menu.btnOpenMiniApp': () => '🚀 Open EDGE Mini App',
  'menu.btnPlans': () => '💎 Subscription / Plans',
  'menu.btnStatus': () => '📊 My Status',
  'menu.btnSupport': () => '🛟 Support',
  'menu.btnLanguage': () => '🌐 Language',
  'menu.btnHelp': () => '❓ Help',
  'menu.btnBackHome': () => '« Back to Main Menu',
  'menu.btnOpenPlansApp': () => '💎 Open Plans in Mini App',
  'menu.btnOpenStatusApp': () => '📊 View Status in Mini App',
  'menu.btnOpenSupportApp': () => '🛟 Open Support in Mini App',
  'menu.btnOpenTrialApp': () => '⚡ Continue Trial in Mini App',
  'menu.btnOpenPairingApp': () => '🔗 Pair Account in Mini App',
  'menu.btnOpenOrderApp': () => '📦 Open Order in Mini App',
  'menu.btnOfficialChannel': () => `📢 Channel (${OFFICIAL_CHANNEL_HANDLE})`,
  'help.body': () =>
    html`${trustedHtml('<b>')}EDGE LICENSE CENTER — Help Guide${trustedHtml('</b>')}

Use the official Mini App for live plan checkout, USDC verification, license status, device slots, and support tickets.

${trustedHtml('<b>')}Available Bot Commands:${trustedHtml('</b>')}
• ${trustedHtml('<code>')}/start${trustedHtml('</code>')} — Open main portal or deep link
• ${trustedHtml('<code>')}/menu${trustedHtml('</code>')} — Show main navigation menu
• ${trustedHtml('<code>')}/language${trustedHtml('</code>')} — Switch between فارسی / English
• ${trustedHtml('<code>')}/help${trustedHtml('</code>')} — View this command guide
• ${trustedHtml('<code>')}/terms${trustedHtml('</code>')} — Terms of service summary
• ${trustedHtml('<code>')}/privacy${trustedHtml('</code>')} — Privacy & data policy

Official channel (required for access): ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')}`,
  'terms.body': () =>
    html`${trustedHtml('<b>')}Terms of Service — ${BRAND_NAME}${trustedHtml('</b>')}

1. ${trustedHtml('<b>')}Official Service:${trustedHtml('</b>')} Subscriptions and EDGE licenses are issued strictly through ${TELEGRAM_BOT_HANDLE} and the official Mini App.
2. ${trustedHtml('<b>')}Payments:${trustedHtml('</b>')} Settlements use ${PAYMENT_NETWORK.tokenStandard} on ${PAYMENT_NETWORK.name}. Blockchain transactions are final once confirmed.
3. ${trustedHtml('<b>')}Device Limits:${trustedHtml('</b>')} Each plan enforces its authorized active device limit and license integrity checks.
4. ${trustedHtml('<b>')}Abuse & Revocation:${trustedHtml('</b>')} Tampering, automated abuse, or unauthorized sharing may result in license revocation without refund.`,
  'privacy.body': () =>
    html`${trustedHtml('<b>')}Privacy Policy — ${BRAND_NAME}${trustedHtml('</b>')}

• ${trustedHtml('<b>')}Minimal Bot State:${trustedHtml('</b>')} The bot stores only your chat language preference, private chat delivery reference, and temporary update replay protection keys.
• ${trustedHtml('<b>')}Canonical Account Data:${trustedHtml('</b>')} Commercial entitlements and device bindings are managed inside the official Telegram Serverless runtime via the Mini App.
• ${trustedHtml('<b>')}Secret Protection:${trustedHtml('</b>')} Pairing tokens, trial tokens, and cryptographic credentials are never exposed in logs or messages.`,
  'commercial.plansHandoff': () =>
    html`${trustedHtml('<b>')}EDGE Subscription Plans${trustedHtml('</b>')}

${trustedHtml(PLANS_BULLETS_EN)}

Live subscription purchases and payments are handled exclusively in the official Mini App via Telegram Serverless (${PAYMENT_NETWORK.name} • Native ${PAYMENT_NETWORK.currencySymbol}).`,
  'commercial.statusHandoff': () =>
    html`${trustedHtml('<b>')}Account, Orders & License Status${trustedHtml('</b>')}

Live subscription, order, and license records are served exclusively through the official Mini App via Telegram Serverless so your latest device bindings and entitlements stay accurate.`,
  'commercial.writeHandoff': () =>
    html`${trustedHtml('<b>')}Complete Action in Mini App${trustedHtml('</b>')}

Commercial transactions in bot chat are handled exclusively inside the official Mini App via Telegram Serverless. Tap below to continue securely.`,
  'commercial.supportHandoff': () =>
    html`${trustedHtml('<b>')}Support Center — ${BRAND_NAME}${trustedHtml('</b>')}

For billing assistance, transaction checks, or technical support, open the Support Center inside the official Mini App or follow ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')}.`,
  'commercial.adminUnavailable': () =>
    html`${trustedHtml('<b>')}Administrative Controls${trustedHtml('</b>')}

Administrative operations are unavailable in public bot chat and require verified Telegram Serverless access.`,
  'deeplink.trialReady': () =>
    html`${trustedHtml('<b>')}EDGE Trial Activation Link${trustedHtml('</b>')}

Your trial handoff link is ready. Tap the button below to open the official EDGE Mini App and complete your trial activation safely.`,
  'deeplink.pairingReady': () =>
    html`${trustedHtml('<b>')}Account Pairing Request${trustedHtml('</b>')}

Your EDGE app pairing link is verified. Tap below to open the Devices & Pairing view in the official Mini App.`,
  'deeplink.planReady': ({ planCode }) =>
    html`${trustedHtml('<b>')}Selected Plan: ${planCode}${trustedHtml('</b>')}

Tap below to open this plan directly in the official EDGE Mini App.`,
  'deeplink.orderReady': ({ orderCode }) =>
    html`${trustedHtml('<b>')}Order Reference: ${trustedHtml('<code>')}${orderCode}${trustedHtml('</code>')}${trustedHtml('</b>')}

Tap below to inspect this order in the official EDGE Mini App.`,
  'deeplink.supportReady': () =>
    html`${trustedHtml('<b>')}EDGE Support Deep Link${trustedHtml('</b>')}

Tap below to open the Support Center directly in the official EDGE Mini App.`,
  'deeplink.invalid': () =>
    html`${trustedHtml('<b>')}Invalid or Unsupported Link${trustedHtml('</b>')}

The link payload you opened is invalid or no longer supported. Use the menu below or open the official EDGE Mini App.`,
  'error.unknownCommand': ({ firstName }) =>
    html`Hello ${firstName}. That command is not recognized.

Use ${trustedHtml('<code>')}/menu${trustedHtml('</code>')}, ${trustedHtml('<code>')}/help${trustedHtml('</code>')}, or ${trustedHtml('<code>')}/language${trustedHtml('</code>')}, or choose an option below:`,
  'error.malformedInput': () =>
    html`Your input could not be processed. Please use ${trustedHtml('<code>')}/menu${trustedHtml('</code>')} or ${trustedHtml('<code>')}/help${trustedHtml('</code>')}.`,
  'error.callbackActorMismatch': () =>
    html`This button belongs to a different Telegram account and cannot be used here.`,
  'error.callbackActorMismatchToast': () => 'Action denied for this account.',
  'error.invalidCallback': () =>
    html`This menu action is no longer valid. Please use the updated menu below.`,
  'error.invalidCallbackToast': () => 'Unsupported menu action.',
  'maintenance.notice': ({ notice }) =>
    html`${trustedHtml('<b>')}${BRAND_NAME}${trustedHtml('</b>')}

${notice}`,
  'maintenance.defaultNotice': () =>
    'Scheduled maintenance is currently in progress. Please try again shortly.',
  'gate.requiredBody': ({ firstName }) =>
    html`${trustedHtml('<b>')}Channel Membership Required${trustedHtml('</b>')}

Hello ${firstName}. To protect service integrity and unlock ${BRAND_NAME} tools and the Mini App, please join our official Telegram channel first:

• Official Channel: ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')}

After joining, tap ${trustedHtml('<b>')}Verify Membership${trustedHtml('</b>')} below.`,
  'gate.stillNotMemberBody': ({ firstName }) =>
    html`${trustedHtml('<b>')}Membership Not Confirmed Yet${trustedHtml('</b>')}

${firstName}, your membership in ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')} was not detected yet.

1. Tap ${trustedHtml('<b>')}Join Official Channel${trustedHtml('</b>')} and make sure you join ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')}.
2. Return here and tap ${trustedHtml('<b>')}Verify Membership${trustedHtml('</b>')} again.`,
  'gate.unavailableBody': ({ firstName }) =>
    html`${trustedHtml('<b>')}Membership Verification Temporarily Unavailable${trustedHtml('</b>')}

${firstName}, we could not verify your membership in ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')} right now due to a temporary Telegram verification issue.

Please ensure you have joined the channel and tap ${trustedHtml('<b>')}Try Verification Again${trustedHtml('</b>')} shortly.`,
  'gate.btnJoinChannel': () => `📢 Join Official Channel (${OFFICIAL_CHANNEL_HANDLE})`,
  'gate.btnVerify': () => '✅ Verify Membership',
  'gate.btnRetryVerify': () => '🔄 Try Verification Again',
  'gate.verifySuccessToast': () => 'Membership verified! Opening menu.',
  'gate.stillNotMemberToast': () => `Please join ${OFFICIAL_CHANNEL_HANDLE} first, then tap Verify.`,
  'gate.unavailableToast': () => 'Verification temporarily unavailable. Please retry.',
};

const FA_CATALOG: LocaleCatalog = {
  'onboarding.prompt': ({ firstName }) =>
    html`${trustedHtml('<b>')}${BRAND_NAME} by ${BRAND_OWNER}${trustedHtml('</b>')}
${trustedHtml('<code>')}${TELEGRAM_BOT_HANDLE}${trustedHtml('</code>')}

خوش آمدید ${firstName}!
لطفاً برای ادامه، زبان مورد نظر خود را انتخاب کنید:

Welcome, ${firstName}!
Please select your preferred language to continue:`,
  'onboarding.buttonFa': () => '🇮🇷 فارسی',
  'onboarding.buttonEn': () => '🇬🇧 English',
  'language.savedToast': () => 'زبان فارسی ذخیره شد.',
  'language.currentLabelFa': () => '🇮🇷 فارسی',
  'language.currentLabelEn': () => '🇬🇧 English (انگلیسی)',
  'language.menuTitle': ({ currentLanguageLabel }) =>
    html`${trustedHtml('<b>')}تنظیمات زبان ربات${trustedHtml('</b>')}

زبان فعلی شما: ${trustedHtml('<b>')}${currentLanguageLabel}${trustedHtml('</b>')}

زبان مورد نظر خود را برای کار با ربات ${BRAND_NAME} انتخاب کنید:`,
  'menu.welcome': ({ firstName }) =>
    html`${trustedHtml('<b>')}${BRAND_NAME} by ${BRAND_OWNER}${trustedHtml('</b>')}
${trustedHtml('<code>')}${TELEGRAM_BOT_HANDLE}${trustedHtml('</code>')}

سلام ${firstName} عزیز، به درگاه رسمی EDGE خوش آمدید.
مدیریت اشتراک، اتصال دستگاه‌ها، فعال‌سازی تست و پشتیبانی به‌صورت مستقیم از طریق Mini App رسمی انجام می‌شود.

• شبکه پرداخت: ${trustedHtml('<b>')}${PAYMENT_NETWORK.name}${trustedHtml('</b>')}
• رمزارز تسویه: ${trustedHtml('<b>')}Native ${PAYMENT_NETWORK.currencySymbol}${trustedHtml('</b>')}
• کانال رسمی: ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')}`,
  'menu.btnOpenMiniApp': () => '🚀 ورود به پنل Mini App',
  'menu.btnPlans': () => '💎 اشتراک و پلن‌ها',
  'menu.btnStatus': () => '📊 وضعیت حساب من',
  'menu.btnSupport': () => '🛟 پشتیبانی',
  'menu.btnLanguage': () => '🌐 تغییر زبان',
  'menu.btnHelp': () => '❓ راهنما',
  'menu.btnBackHome': () => '« بازگشت به منوی اصلی',
  'menu.btnOpenPlansApp': () => '💎 مشاهده پلن‌ها در Mini App',
  'menu.btnOpenStatusApp': () => '📊 مشاهده وضعیت در Mini App',
  'menu.btnOpenSupportApp': () => '🛟 ورود به پشتیبانی در Mini App',
  'menu.btnOpenTrialApp': () => '⚡ ادامه فعال‌سازی تست در Mini App',
  'menu.btnOpenPairingApp': () => '🔗 اتصال حساب در Mini App',
  'menu.btnOpenOrderApp': () => '📦 مشاهده سفارش در Mini App',
  'menu.btnOfficialChannel': () => `📢 کانال رسمی (${OFFICIAL_CHANNEL_HANDLE})`,
  'help.body': () =>
    html`${trustedHtml('<b>')}راهنمای رسمی EDGE LICENSE CENTER${trustedHtml('</b>')}

برای خرید اشتراک، بررسی پرداخت USDC، وضعیت لایسنس، مدیریت دستگاه‌ها و ارسال تیکت از Mini App رسمی استفاده کنید.

${trustedHtml('<b>')}دستورهای در دسترس ربات:${trustedHtml('</b>')}
• ${trustedHtml('<code>')}/start${trustedHtml('</code>')} — شروع و باز کردن منو یا لینک مستقیم
• ${trustedHtml('<code>')}/menu${trustedHtml('</code>')} — نمایش منوی اصلی ربات
• ${trustedHtml('<code>')}/language${trustedHtml('</code>')} — تغییر زبان بین فارسی و English
• ${trustedHtml('<code>')}/help${trustedHtml('</code>')} — نمایش این راهنما
• ${trustedHtml('<code>')}/terms${trustedHtml('</code>')} — خلاصه قوانین و شرایط استفاده
• ${trustedHtml('<code>')}/privacy${trustedHtml('</code>')} — سیاست حریم خصوصی و حفاظت از داده

کانال رسمی (عضویت برای دسترسی الزامی است): ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')}`,
  'terms.body': () =>
    html`${trustedHtml('<b>')}شرایط و قوانین استفاده — ${BRAND_NAME}${trustedHtml('</b>')}

۱. ${trustedHtml('<b>')}مرجع رسمی:${trustedHtml('</b>')} فروش و صدور لایسنس EDGE صرفاً از طریق ربات ${TELEGRAM_BOT_HANDLE} و Mini App رسمی انجام می‌شود.
۲. ${trustedHtml('<b>')}پرداخت‌ها:${trustedHtml('</b>')} تسویه فقط با ${PAYMENT_NETWORK.tokenStandard} روی شبکه ${PAYMENT_NETWORK.name} انجام شده و تراکنش‌های تأییدشده بلاکچین برگشت‌ناپذیر هستند.
۳. ${trustedHtml('<b>')}ظرفیت دستگاه:${trustedHtml('</b>')} هر پلن دارای سقف مجاز دستگاه هم‌زمان و بررسی اصالت لایسنس است.
۴. ${trustedHtml('<b>')}سوءاستفاده:${trustedHtml('</b>')} دستکاری، اشتراک‌گذاری غیرمجاز یا استفاده خودکار مخرب موجب ابطال لایسنس بدون بازگشت وجه می‌شود.`,
  'privacy.body': () =>
    html`${trustedHtml('<b>')}حریم خصوصی — ${BRAND_NAME}${trustedHtml('</b>')}

• ${trustedHtml('<b>')}حداقل داده عملیاتی:${trustedHtml('</b>')} ربات فقط زبان انتخابی چت، شناسه چت خصوصی و رکورد موقت جلوگیری از پردازش تکراری پیام‌ها را نگهداری می‌کند.
• ${trustedHtml('<b>')}داده‌های اشتراک:${trustedHtml('</b>')} اطلاعات تجاری، اشتراک‌ها و اتصال دستگاه‌ها به‌طور متمرکز در بستر رسمی Telegram Serverless و از طریق Mini App پردازش می‌شود.
• ${trustedHtml('<b>')}محرمانگی توکن‌ها:${trustedHtml('</b>')} توکن‌های تست، اتصال و کلیدهای امنیتی هرگز در لاگ‌ها یا پیام‌ها نمایش داده نمی‌شوند.`,
  'commercial.plansHandoff': () =>
    html`${trustedHtml('<b>')}پلن‌های رسمی اشتراک EDGE${trustedHtml('</b>')}

${trustedHtml(PLANS_BULLETS_FA)}

خرید، تمدید و پرداخت زنده اشتراک‌ها صرفاً از طریق Mini App رسمی و بر بستر Telegram Serverless انجام می‌شود (${PAYMENT_NETWORK.name} • Native ${PAYMENT_NETWORK.currencySymbol}).`,
  'commercial.statusHandoff': () =>
    html`${trustedHtml('<b>')}وضعیت حساب، سفارش‌ها و لایسنس‌ها${trustedHtml('</b>')}

اطلاعات زنده اشتراک‌ها، سفارش‌ها و لایسنس‌های فعال شما صرفاً از طریق Mini App رسمی (Telegram Serverless) نمایش داده می‌شود تا وضعیت دستگاه‌ها همیشه دقیق باشد.`,
  'commercial.writeHandoff': () =>
    html`${trustedHtml('<b>')}ادامه عملیات در Mini App${trustedHtml('</b>')}

ثبت سفارش و تراکنش در چت ربات غیرفعال است و به‌طور انحصاری از طریق Mini App رسمی (Telegram Serverless) انجام می‌شود.`,
  'commercial.supportHandoff': () =>
    html`${trustedHtml('<b>')}مرکز پشتیبانی — ${BRAND_NAME}${trustedHtml('</b>')}

برای پیگیری پرداخت، راهنمایی فنی یا ارسال تیکت پشتیبانی، بخش پشتیبانی را در Mini App رسمی باز کنید یا کانال ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')} را دنبال نمایید.`,
  'commercial.adminUnavailable': () =>
    html`${trustedHtml('<b>')}بخش مدیریت${trustedHtml('</b>')}

ابزارهای مدیریتی در چت عمومی ربات فعال نیستند و نیازمند دسترسی تأییدشده Telegram Serverless هستند.`,
  'deeplink.trialReady': () =>
    html`${trustedHtml('<b>')}لینک فعال‌سازی دوره تست EDGE${trustedHtml('</b>')}

لینک انتقال تست شما آماده است. برای ادامه امن و فعال‌سازی تست، دکمه زیر را لمس کنید تا Mini App رسمی باز شود.`,
  'deeplink.pairingReady': () =>
    html`${trustedHtml('<b>')}درخواست اتصال حساب EDGE${trustedHtml('</b>')}

لینک اتصال اپلیکیشن به حساب شما تأیید شد. برای تکمیل اتصال در بخش دستگاه‌ها، دکمه زیر را لمس کنید.`,
  'deeplink.planReady': ({ planCode }) =>
    html`${trustedHtml('<b>')}پلن انتخاب‌شده: ${planCode}${trustedHtml('</b>')}

برای مشاهده جزئیات و خرید این پلن، دکمه زیر را در Mini App رسمی باز کنید.`,
  'deeplink.orderReady': ({ orderCode }) =>
    html`${trustedHtml('<b>')}شناسه سفارش: ${trustedHtml('<code>')}${orderCode}${trustedHtml('</code>')}${trustedHtml('</b>')}

برای مشاهده و پیگیری این سفارش، دکمه زیر را در Mini App رسمی باز کنید.`,
  'deeplink.supportReady': () =>
    html`${trustedHtml('<b>')}ورود مستقیم به پشتیبانی EDGE${trustedHtml('</b>')}

برای باز کردن بخش پشتیبانی در Mini App رسمی، دکمه زیر را لمس کنید.`,
  'deeplink.invalid': () =>
    html`${trustedHtml('<b>')}لینک نامعتبر یا پشتیبانی‌نشده${trustedHtml('</b>')}

شناسه لینک ارسال‌شده معتبر نیست. لطفاً از منوی زیر استفاده کنید یا Mini App رسمی را باز کنید.`,
  'error.unknownCommand': ({ firstName }) =>
    html`سلام ${firstName}. این دستور برای ربات شناخته‌شده نیست.

می‌توانید از دستورهای ${trustedHtml('<code>')}/menu${trustedHtml('</code>')}، ${trustedHtml('<code>')}/help${trustedHtml('</code>')} یا ${trustedHtml('<code>')}/language${trustedHtml('</code>')} یا دکمه‌های زیر استفاده کنید:`,
  'error.malformedInput': () =>
    html`ورودی ارسال‌شده قابل پردازش نیست. لطفاً از ${trustedHtml('<code>')}/menu${trustedHtml('</code>')} یا ${trustedHtml('<code>')}/help${trustedHtml('</code>')} استفاده کنید.`,
  'error.callbackActorMismatch': () =>
    html`این دکمه متعلق به حساب تلگرام دیگری است و امکان استفاده از آن وجود ندارد.`,
  'error.callbackActorMismatchToast': () => 'دسترسی این دکمه برای حساب شما مجاز نیست.',
  'error.invalidCallback': () =>
    html`این گزینه منو دیگر معتبر نیست. لطفاً از منوی به‌روزشده زیر استفاده کنید.`,
  'error.invalidCallbackToast': () => 'گزینه نامعتبر است.',
  'maintenance.notice': ({ notice }) =>
    html`${trustedHtml('<b>')}${BRAND_NAME}${trustedHtml('</b>')}

${notice}`,
  'maintenance.defaultNotice': () =>
    'سرویس ربات موقتاً در حال بروزرسانی فنی است. لطفاً کمی بعد دوباره تلاش کنید.',
  'gate.requiredBody': ({ firstName }) =>
    html`${trustedHtml('<b>')}عضویت در کانال رسمی الزامی است${trustedHtml('</b>')}

سلام ${firstName} عزیز. برای استفاده از امکانات ${BRAND_NAME} و ورود به Mini App، ابتدا باید عضو کانال رسمی مجموعه شوید:

• کانال رسمی: ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')}

پس از عضویت، دکمه ${trustedHtml('<b>')}بررسی عضویت${trustedHtml('</b>')} را لمس کنید.`,
  'gate.stillNotMemberBody': ({ firstName }) =>
    html`${trustedHtml('<b>')}عضویت شما هنوز تأیید نشده است${trustedHtml('</b>')}

${firstName} عزیز، عضویت شما در کانال ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')} هنوز ثبت نشده است.

۱. ابتدا دکمه ${trustedHtml('<b>')}عضویت در کانال رسمی${trustedHtml('</b>')} را بزنید و وارد کانال شوید.
۲. سپس برگردید و دکمه ${trustedHtml('<b>')}بررسی عضویت${trustedHtml('</b>')} را دوباره لمس کنید.`,
  'gate.unavailableBody': ({ firstName }) =>
    html`${trustedHtml('<b>')}بررسی عضویت موقتاً در دسترس نیست${trustedHtml('</b>')}

${firstName} عزیز، به دلیل خطای موقت در استعلام وضعیت از تلگرام، امکان تأیید عضویت شما در کانال ${trustedHtml('<code>')}${OFFICIAL_CHANNEL_HANDLE}${trustedHtml('</code>')} در این لحظه وجود ندارد.

لطفاً از عضویت خود مطمئن شوید و چند لحظه بعد دکمه ${trustedHtml('<b>')}تلاش مجدد بررسی عضویت${trustedHtml('</b>')} را لمس کنید.`,
  'gate.btnJoinChannel': () => `📢 عضویت در کانال رسمی (${OFFICIAL_CHANNEL_HANDLE})`,
  'gate.btnVerify': () => '✅ بررسی عضویت',
  'gate.btnRetryVerify': () => '🔄 تلاش مجدد بررسی عضویت',
  'gate.verifySuccessToast': () => 'عضویت شما تأیید شد! منو باز شد.',
  'gate.stillNotMemberToast': () => `ابتدا در کانال ${OFFICIAL_CHANNEL_HANDLE} عضو شوید، سپس بررسی را بزنید.`,
  'gate.unavailableToast': () => 'بررسی عضویت موقتاً در دسترس نیست. دوباره تلاش کنید.',
};

const CATALOGS: Record<BotLocale, LocaleCatalog> = {
  en: EN_CATALOG,
  fa: FA_CATALOG,
};

type KeysWithNoVars = {
  [K in BotTranslationKey]: BotTranslationVarsMap[K] extends Record<string, never> ? K : never;
}[BotTranslationKey];

type KeysWithVars = Exclude<BotTranslationKey, KeysWithNoVars>;

export function t(locale: BotLocale, key: KeysWithNoVars): string;
export function t<K extends KeysWithVars>(
  locale: BotLocale,
  key: K,
  variables: BotTranslationVarsMap[K]
): string;
export function t<K extends BotTranslationKey>(
  locale: BotLocale,
  key: K,
  variables?: BotTranslationVarsMap[K]
): string {
  const catalog = CATALOGS[locale] ?? CATALOGS.fa;
  const renderer = catalog[key] as TranslationRenderer<BotTranslationVarsMap[K]>;
  return renderer((variables ?? {}) as BotTranslationVarsMap[K]);
}
