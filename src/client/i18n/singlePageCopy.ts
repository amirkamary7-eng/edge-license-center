/**
 * EDGE LICENSE CENTER by AMIRBTC — Phase 57 Single-Page Mini App Copy
 *
 * Strictly composed from existing verified repository strings, constants,
 * and bot policy clauses (`dictionaries.ts`, `src/server/bot/runtime/i18n.ts`,
 * `src/shared/constants.ts`). Zero fabricated legal clauses, emails, addresses,
 * or URLs. Missing formal legal/contact items are explicitly disclosed.
 */

import {
  BRAND_NAME,
  BRAND_OWNER,
  OFFICIAL_CHANNEL_HANDLE,
  OFFICIAL_CHANNEL_URL,
  PAYMENT_NETWORK,
  PRODUCT_NAME,
  TELEGRAM_BOT_HANDLE,
} from '../../shared/constants';
import type { AppLocale } from './locale';

export type FooterModalKind = 'about' | 'terms' | 'privacy' | 'contact';

export interface FaqEntry {
  id: string;
  question: string;
  answer: string;
}

export interface LegalSection {
  heading: string;
  body: string;
}

export interface SinglePageCopy {
  brandTitle: string;
  brandSubtitle: string;
  guestName: string;
  notificationsAria: string;
  connection: {
    CONNECTED: string;
    'NOT CONNECTED': string;
    UNKNOWN: string;
    caption: string;
  };
  hero: {
    eyebrow: string;
    ACTIVE_PRO: { title: string; description: string };
    ACTIVE_TRIAL: { title: string; description: string };
    NO_ACTIVE_SUBSCRIPTION: { title: string; description: string };
    EXPIRED: { title: string; description: string };
    GUEST: { title: string; description: string };
    LOADING: { title: string; description: string };
    ERROR: { title: string; description: string };
    planLabel: string;
    expiresLabel: string;
    remainingDaysUnit: string;
    devicesLabel: string;
    pendingOrderNotice: string;
    pendingOrderCta: string;
    viewPlansCta: string;
    openBotCta: string;
    retryCta: string;
    ownerConsoleCta: string;
  };
  quickActions: {
    sectionTitle: string;
    supportTitle: string;
    supportSubtitle: string;
    faqTitle: string;
    faqSubtitle: string;
  };
  plans: {
    sectionTitle: string;
    sectionSubtitle: string;
    bestValueBadge: string;
    savingsPrefix: string;
    daysUnit: string;
    deviceSingular: string;
    devicePlural: string;
    featureRsa: string;
    featurePolygon: string;
    selectCta: string;
    renewCta: string;
    catalogFallbackNote: string;
    catalogErrorNote: string;
  };
  intro: {
    eyebrow: string;
    title: string;
    summary: string;
    pillars: Array<{ title: string; detail: string }>;
  };
  footer: {
    about: string;
    terms: string;
    privacy: string;
    contact: string;
    copyright: string;
    langSwitchLabel: string;
  };
  modals: {
    close: string;
    faqTitle: string;
    supportTitle: string;
    notificationsTitle: string;
    about: {
      title: string;
      intro: string;
      sections: LegalSection[];
      missingNote: string;
    };
    terms: {
      title: string;
      intro: string;
      sections: LegalSection[];
      missingNote: string;
    };
    privacy: {
      title: string;
      intro: string;
      sections: LegalSection[];
      missingNote: string;
    };
    contact: {
      title: string;
      intro: string;
      botLabel: string;
      channelLabel: string;
      openBotCta: string;
      openChannelCta: string;
      openSupportModalCta: string;
      missingNote: string;
    };
  };
  faqItems: FaqEntry[];
}

export const TELEGRAM_BOT_URL = `https://t.me/${TELEGRAM_BOT_HANDLE.replace(/^@/, '')}`;

const FA_COPY: SinglePageCopy = {
  brandTitle: 'EDGE',
  brandSubtitle: `by ${BRAND_OWNER}`,
  guestName: 'کاربر مهمان',
  notificationsAria: 'اعلان‌ها',
  connection: {
    CONNECTED: 'متصل',
    'NOT CONNECTED': 'متصل نیست',
    UNKNOWN: 'نامشخص',
    caption: 'اتصال اپ EDGE',
  },
  hero: {
    eyebrow: 'وضعیت اشتراک',
    ACTIVE_PRO: {
      title: 'اشتراک PRO فعال است',
      description: 'دسترسی کامل به امکانات حرفه‌ای بر اساس اطلاعات تأییدشده حساب شما فعال است.',
    },
    ACTIVE_TRIAL: {
      title: 'دوره آزمایشی فعال است',
      description: 'دسترسی آزمایشی شما بر اساس رسید معتبر سرور فعال است.',
    },
    NO_ACTIVE_SUBSCRIPTION: {
      title: 'اشتراک فعالی وجود ندارد',
      description: 'برای فعال‌سازی دسترسی حرفه‌ای، یکی از پلن‌های رسمی زیر را انتخاب کنید.',
    },
    EXPIRED: {
      title: 'اشتراک شما منقضی شده است',
      description: 'برای بازیابی دسترسی، می‌توانید یکی از پلن‌های زیر را برای تمدید انتخاب کنید.',
    },
    GUEST: {
      title: 'حالت مهمان',
      description: 'برای مشاهده وضعیت واقعی اشتراک و اتصال اپلیکیشن، مینی‌اپ را از طریق ربات رسمی تلگرام باز کنید.',
    },
    LOADING: {
      title: 'در حال بررسی وضعیت اشتراک...',
      description: 'اطلاعات حساب به‌صورت مستقیم از سرور دریافت می‌شود.',
    },
    ERROR: {
      title: 'دریافت وضعیت اشتراک ناموفق بود',
      description: 'ارتباط با سرور یا تأیید نشست انجام نشد. لطفاً دوباره تلاش کنید.',
    },
    planLabel: 'پلن فعال',
    expiresLabel: 'تاریخ انقضا',
    remainingDaysUnit: 'روز باقی‌مانده',
    devicesLabel: 'دستگاه‌های متصل',
    pendingOrderNotice: 'یک سفارش در انتظار پرداخت یا تأیید دارید',
    pendingOrderCta: 'ادامه پرداخت / ثبت TxID',
    viewPlansCta: 'مشاهده پلن‌ها',
    openBotCta: 'ورود به ربات رسمی',
    retryCta: 'تلاش مجدد',
    ownerConsoleCta: 'کنسول مدیریت مالک',
  },
  quickActions: {
    sectionTitle: 'دسترسی سریع',
    supportTitle: 'پشتیبانی',
    supportSubtitle: 'ثبت و پیگیری تیکت رسمی',
    faqTitle: 'سوالات متداول',
    faqSubtitle: 'راهنمای پرداخت و لایسنس',
  },
  plans: {
    sectionTitle: 'پلن‌های اشتراک',
    sectionSubtitle: `تسویه مستقیم با Native ${PAYMENT_NETWORK.currencySymbol} روی شبکه ${PAYMENT_NETWORK.name}`,
    bestValueBadge: 'BEST VALUE',
    savingsPrefix: 'صرفه‌جویی',
    daysUnit: 'روز دسترسی کامل',
    deviceSingular: 'دستگاه مجاز',
    devicePlural: 'دستگاه مجاز هم‌زمان',
    featureRsa: 'لایسنس با امضای رمزنگاری RSA-2048',
    featurePolygon: `پرداخت آن‌چین ${PAYMENT_NETWORK.name} (USDC)`,
    selectCta: 'انتخاب پلن',
    renewCta: 'تمدید اشتراک',
    catalogFallbackNote: 'در نبود اتصال احراز هویت‌شده، کاتالوگ ثابت مرجع نمایش داده می‌شود.',
    catalogErrorNote: 'دریافت کاتالوگ زنده ناموفق بود؛ قیمت‌های ثابت مرجع نمایش داده می‌شوند.',
  },
  intro: {
    eyebrow: `معرفی ${PRODUCT_NAME}`,
    title: 'مرکز رسمی مدیریت لایسنس و اشتراک',
    summary:
      'EDGE LICENSE CENTER پلتفرم رسمی مدیریت حساب، اشتراک و لایسنس مجموعه AMIRBTC است که صدور لایسنس، بررسی پرداخت و پشتیبانی را به‌صورت متمرکز و ایمن در تلگرام ارائه می‌دهد.',
    pillars: [
      {
        title: 'امضای رمزنگاری RSA-2048',
        detail: 'تمام لایسنس‌ها با امضای دیجیتال معتبر و سقف مجاز دستگاه صادر می‌شوند.',
      },
      {
        title: `تسویه ${PAYMENT_NETWORK.name}`,
        detail: `پرداخت‌ها با ${PAYMENT_NETWORK.tokenStandard} به‌صورت شفاف و قابل پیگیری انجام می‌شوند.`,
      },
      {
        title: 'اتصال واقعی و قابل راستی‌آزمایی',
        detail: 'وضعیت اتصال اپلیکیشن EDGE فقط بر اساس دستگاه‌های متصل تأییدشده نمایش داده می‌شود.',
      },
    ],
  },
  footer: {
    about: 'درباره ما',
    terms: 'قوانین و شرایط',
    privacy: 'حریم خصوصی',
    contact: 'تماس با ما',
    copyright: 'EDGE by AMIRBTC',
    langSwitchLabel: 'تغییر زبان',
  },
  modals: {
    close: 'بستن',
    faqTitle: 'سوالات متداول',
    supportTitle: 'پشتیبانی رسمی',
    notificationsTitle: 'اعلان‌ها',
    about: {
      title: 'درباره AMIRBTC',
      intro: 'EDGE LICENSE CENTER پلتفرم رسمی مدیریت حساب، اشتراک و لایسنس مجموعه AMIRBTC است.',
      sections: [
        {
          heading: 'زیرساخت رسمی صدور لایسنس',
          body: `خرید، تمدید، بررسی پرداخت ${PAYMENT_NETWORK.currencySymbol} روی شبکه ${PAYMENT_NETWORK.name} و صدور لایسنس‌های امضاشده RSA-2048 به‌صورت انحصاری از طریق ربات ${TELEGRAM_BOT_HANDLE} و همین Mini App رسمی انجام می‌شود.`,
        },
        {
          heading: 'کانال رسمی مجموعه',
          body: `اطلاعیه‌ها و عضویت اجباری جهت دسترسی به سرویس از طریق کانال رسمی ${OFFICIAL_CHANNEL_HANDLE} انجام می‌گردد.`,
        },
      ],
      missingNote:
        'محتوای مفقود: تاریخچه رسمی برند، معرفی تفصیلی تیم و آدرس وب‌سایت مستقل در مخزن پروژه ثبت نشده‌اند.',
    },
    terms: {
      title: 'قوانین و شرایط استفاده',
      intro:
        'تمام لایسنس‌های EDGE با امضای رمزنگاری RSA-2048 صادر می‌شوند و صرفاً برای تعداد دستگاه مجاز هر پلن معتبر هستند.',
      sections: [
        {
          heading: '۱. مرجع رسمی',
          body: `فروش و صدور لایسنس EDGE صرفاً از طریق ربات ${TELEGRAM_BOT_HANDLE} و Mini App رسمی انجام می‌شود.`,
        },
        {
          heading: '۲. پرداخت‌ها',
          body: `تسویه فقط با ${PAYMENT_NETWORK.tokenStandard} روی شبکه ${PAYMENT_NETWORK.name} انجام شده و تراکنش‌های تأییدشده بلاکچین برگشت‌ناپذیر هستند.`,
        },
        {
          heading: '۳. ظرفیت دستگاه',
          body: 'هر پلن دارای سقف مجاز دستگاه هم‌زمان و بررسی اصالت لایسنس است.',
        },
        {
          heading: '۴. سوءاستفاده',
          body: 'دستکاری، اشتراک‌گذاری غیرمجاز یا استفاده خودکار مخرب موجب ابطال لایسنس بدون بازگشت وجه می‌شود.',
        },
      ],
      missingNote:
        'محتوای مفقود: متن کامل حقوقی بررسی‌شده توسط مشاور حقوقی (شامل حوزه قضایی، شرایط استثنای بازگشت وجه و تاریخ آخرین بازنگری) هنوز در پروژه ثبت نشده است.',
    },
    privacy: {
      title: 'سیاست حفظ حریم خصوصی',
      intro:
        'هویت تلگرام شما فقط با امضای رمزنگاری تلگرام تأیید می‌شود. هیچ کلید خصوصی یا اطلاعات حساسی روی دستگاه دیگران ذخیره نمی‌شود.',
      sections: [
        {
          heading: 'حداقل داده عملیاتی',
          body: 'ربات فقط زبان انتخابی چت، شناسه چت خصوصی و رکورد موقت جلوگیری از پردازش تکراری پیام‌ها را نگهداری می‌کند.',
        },
        {
          heading: 'داده‌های اشتراک و دستگاه',
          body: 'اطلاعات تجاری، اشتراک‌ها و اتصال دستگاه‌ها به‌طور متمرکز در بستر رسمی Telegram Serverless و از طریق Mini App پردازش می‌شود.',
        },
        {
          heading: 'محرمانگی توکن‌ها و کلیدها',
          body: 'توکن‌های تست، اتصال و کلیدهای امنیتی هرگز در لاگ‌ها یا پیام‌ها نمایش داده نمی‌شوند.',
        },
      ],
      missingNote:
        'محتوای مفقود: مدت‌زمان دقیق نگهداری لاگ‌ها، سازوکار رسمی درخواست حذف داده و ایمیل مسئول حفاظت از داده هنوز در پروژه ثبت نشده‌اند.',
    },
    contact: {
      title: 'تماس با ما',
      intro: `ربات رسمی پشتیبانی و صدور لایسنس: ${TELEGRAM_BOT_HANDLE}`,
      botLabel: 'ربات رسمی تلگرام',
      channelLabel: 'کانال رسمی اطلاع‌رسانی',
      openBotCta: 'ورود به ربات',
      openChannelCta: 'مشاهده کانال',
      openSupportModalCta: 'ارسال تیکت در پشتیبانی',
      missingNote:
        'محتوای مفقود: آدرس ایمیل پشتیبانی، شماره تماس، نشانی پستی یا وب‌سایت رسمی در مخزن پروژه ثبت نشده است.',
    },
  },
  faqItems: [
    {
      id: 'payment-network',
      question: 'پرداخت اشتراک از چه شبکه و رمزارزی انجام می‌شود؟',
      answer: `تسویه تمام پلن‌ها با ${PAYMENT_NETWORK.tokenStandard} روی شبکه ${PAYMENT_NETWORK.name} انجام می‌شود. پس از ثبت سفارش، مبلغ دقیق USDC و آدرس مقصد در پنجره Checkout نمایش داده می‌شود.`,
    },
    {
      id: 'connection-status',
      question: 'چرا پس از ورود به تلگرام وضعیت اتصال ممکن است «متصل نیست» یا «نامشخص» باشد؟',
      answer:
        'ورود به حساب تلگرام به‌تنهایی به معنای اتصال اپلیکیشن اندروید EDGE نیست. وضعیت «متصل» تنها زمانی نمایش داده می‌شود که دستگاه شما به‌صورت واقعی و معتبر به اشتراک متصل شده باشد.',
    },
    {
      id: 'device-limit',
      question: 'هر اشتراک روی چند دستگاه فعال است؟',
      answer:
        'هر پلن در رابط کاربری اشتراک برای ۱ دستگاه فعال ارائه می‌شود و تعویض دستگاه فقط از طریق پشتیبانی رسمی انجام می‌گردد.',
    },
    {
      id: 'license-security',
      question: 'امنیت لایسنس‌های صادرشده چگونه تضمین می‌شود؟',
      answer:
        'تمام لایسنس‌های EDGE با امضای رمزنگاری RSA-2048 صادر می‌شوند و کلید خصوصی هیچ‌گاه در سمت کاربر قرار نمی‌گیرد.',
    },
    {
      id: 'channel-gate',
      question: 'آیا عضویت در کانال رسمی برای استفاده از مینی‌اپ الزامی است؟',
      answer: `بله، برای محافظت از یکپارچگی سرویس، عضویت در کانال رسمی ${OFFICIAL_CHANNEL_HANDLE} پیش از دسترسی به حساب بررسی می‌شود.`,
    },
    {
      id: 'support',
      question: 'چگونه درخواست پشتیبانی ثبت کنم؟',
      answer: `می‌توانید از دکمه «پشتیبانی» در همین صفحه تیکت رسمی ثبت کنید یا از طریق ربات ${TELEGRAM_BOT_HANDLE} با مجموعه در ارتباط باشید.`,
    },
  ],
};

const EN_COPY: SinglePageCopy = {
  brandTitle: 'EDGE',
  brandSubtitle: `by ${BRAND_OWNER}`,
  guestName: 'Guest',
  notificationsAria: 'Notifications',
  connection: {
    CONNECTED: 'CONNECTED',
    'NOT CONNECTED': 'NOT CONNECTED',
    UNKNOWN: 'UNKNOWN',
    caption: 'EDGE App',
  },
  hero: {
    eyebrow: 'Subscription Status',
    ACTIVE_PRO: {
      title: 'ACTIVE PRO',
      description: 'Full access is active based on verified records from your account.',
    },
    ACTIVE_TRIAL: {
      title: 'ACTIVE TRIAL',
      description: 'Your trial access is active based on a verified server receipt.',
    },
    NO_ACTIVE_SUBSCRIPTION: {
      title: 'NO ACTIVE SUBSCRIPTION',
      description: 'Select one of the official plans below to activate access.',
    },
    EXPIRED: {
      title: 'EXPIRED',
      description: 'Your previous subscription has expired. Choose a plan below to renew.',
    },
    GUEST: {
      title: 'GUEST',
      description: 'Open this Mini App through the official Telegram bot to load your real subscription and connection status.',
    },
    LOADING: {
      title: 'LOADING',
      description: 'Retrieving live subscription records from the server.',
    },
    ERROR: {
      title: 'ERROR',
      description: 'Unable to load verified subscription status. Please try again.',
    },
    planLabel: 'Active Plan',
    expiresLabel: 'Expires',
    remainingDaysUnit: 'days left',
    devicesLabel: 'Bound Devices',
    pendingOrderNotice: 'You have an order awaiting payment or verification',
    pendingOrderCta: 'Continue Checkout / Submit TxID',
    viewPlansCta: 'View Plans',
    openBotCta: 'Open Official Bot',
    retryCta: 'Retry',
    ownerConsoleCta: 'Owner Console',
  },
  quickActions: {
    sectionTitle: 'Quick Actions',
    supportTitle: 'Support',
    supportSubtitle: 'Create and track official tickets',
    faqTitle: 'FAQ',
    faqSubtitle: 'Payments, licenses, and connection',
  },
  plans: {
    sectionTitle: 'Subscription Plans',
    sectionSubtitle: `Direct settlement in Native ${PAYMENT_NETWORK.currencySymbol} on ${PAYMENT_NETWORK.name}`,
    bestValueBadge: 'BEST VALUE',
    savingsPrefix: 'Save',
    daysUnit: 'days full access',
    deviceSingular: 'authorized device',
    devicePlural: 'authorized devices',
    featureRsa: 'RSA-2048 cryptographically signed license',
    featurePolygon: `${PAYMENT_NETWORK.name} on-chain USDC settlement`,
    selectCta: 'Select Plan',
    renewCta: 'Renew Plan',
    catalogFallbackNote: 'Showing authoritative reference catalog while unauthenticated.',
    catalogErrorNote: 'Live catalog request failed; displaying frozen reference prices.',
  },
  intro: {
    eyebrow: `About ${PRODUCT_NAME}`,
    title: 'Official License & Subscription Center',
    summary:
      'EDGE LICENSE CENTER is the official account, subscription, device, and support platform for EDGE by AMIRBTC—built for transparent payments and cryptographically signed licensing inside Telegram.',
    pillars: [
      {
        title: 'RSA-2048 Signed Licenses',
        detail: 'Every license is cryptographically signed and bound strictly to your plan’s device allowance.',
      },
      {
        title: `${PAYMENT_NETWORK.name} Settlement`,
        detail: `On-chain verification uses ${PAYMENT_NETWORK.tokenStandard} with exact payable tracking.`,
      },
      {
        title: 'Truthful App Pairing',
        detail: 'Android connection status displays CONNECTED only when real bound device data is verified.',
      },
    ],
  },
  footer: {
    about: 'About',
    terms: 'Terms & Conditions',
    privacy: 'Privacy Policy',
    contact: 'Contact Us',
    copyright: 'EDGE by AMIRBTC',
    langSwitchLabel: 'Switch language',
  },
  modals: {
    close: 'Close',
    faqTitle: 'Frequently Asked Questions',
    supportTitle: 'Official Support',
    notificationsTitle: 'Notifications',
    about: {
      title: 'About AMIRBTC',
      intro:
        'EDGE LICENSE CENTER is the official account, subscription, device, and support platform for EDGE by AMIRBTC.',
      sections: [
        {
          heading: 'Official Licensing Portal',
          body: `Purchases, renewals, ${PAYMENT_NETWORK.name} ${PAYMENT_NETWORK.currencySymbol} verification, and RSA-2048 signed license delivery operate exclusively through ${TELEGRAM_BOT_HANDLE} and this official Mini App.`,
        },
        {
          heading: 'Official Channel',
          body: `Announcements and mandatory membership verification are managed through ${OFFICIAL_CHANNEL_HANDLE}.`,
        },
      ],
      missingNote:
        'Missing content: Official company history, team background, and external website URL are not provided in the repository.',
    },
    terms: {
      title: 'Terms & Conditions',
      intro:
        'All EDGE licenses are cryptographically signed with RSA-2048 and remain valid strictly up to the bound device allowance of the purchased plan.',
      sections: [
        {
          heading: '1. Official Service',
          body: `Subscriptions and EDGE licenses are issued strictly through ${TELEGRAM_BOT_HANDLE} and the official Mini App.`,
        },
        {
          heading: '2. Payments',
          body: `Settlements use ${PAYMENT_NETWORK.tokenStandard} on ${PAYMENT_NETWORK.name}. Blockchain transactions are final once confirmed.`,
        },
        {
          heading: '3. Device Limits',
          body: 'Each plan enforces its authorized active device limit and license integrity checks.',
        },
        {
          heading: '4. Abuse & Revocation',
          body: 'Tampering, automated abuse, or unauthorized sharing may result in license revocation without refund.',
        },
      ],
      missingNote:
        'Missing content: Full lawyer-reviewed legal terms (governing law, dispute resolution, formal refund exceptions, and effective date) are not yet supplied in the repository.',
    },
    privacy: {
      title: 'Privacy Policy',
      intro:
        'Your Telegram identity is verified solely via signed Telegram initData. No RSA private keys or unnecessary personal fields are exposed or stored on unauthorized devices.',
      sections: [
        {
          heading: 'Minimal Bot State',
          body: 'The bot stores only your chat language preference, private chat delivery reference, and temporary update replay protection keys.',
        },
        {
          heading: 'Canonical Account Data',
          body: 'Commercial entitlements and device bindings are managed inside the official Telegram Serverless runtime via the Mini App.',
        },
        {
          heading: 'Secret Protection',
          body: 'Pairing tokens, trial tokens, and cryptographic credentials are never exposed in logs or messages.',
        },
      ],
      missingNote:
        'Missing content: Formal data-retention schedules, deletion-request procedures, and a designated privacy contact email are not yet supplied in the repository.',
    },
    contact: {
      title: 'Contact Us',
      intro: `Official Telegram support and license bot: ${TELEGRAM_BOT_HANDLE}`,
      botLabel: 'Official Telegram Bot',
      channelLabel: 'Official Channel',
      openBotCta: 'Open Bot',
      openChannelCta: 'Open Channel',
      openSupportModalCta: 'Open Support Tickets',
      missingNote:
        'Missing content: No official support email address, telephone number, postal address, or external website URL is present in the repository.',
    },
  },
  faqItems: [
    {
      id: 'payment-network',
      question: 'Which network and token are used for payments?',
      answer: `All plans settle in ${PAYMENT_NETWORK.tokenStandard} on ${PAYMENT_NETWORK.name}. After creating an order, the exact payable USDC amount and destination wallet appear inside Checkout.`,
    },
    {
      id: 'connection-status',
      question: 'Why can app connection show NOT CONNECTED or UNKNOWN after signing in to Telegram?',
      answer:
        'A valid Telegram session does not mean the EDGE Android app is paired. CONNECTED is shown only when verified bound device data exists from the backend.',
    },
    {
      id: 'device-limit',
      question: 'How many active devices are included?',
      answer:
        'Each plan in the subscription experience is displayed for 1 Active Device. Device switching is handled through official support only.',
    },
    {
      id: 'license-security',
      question: 'How are EDGE licenses protected?',
      answer:
        'Every EDGE license is signed with RSA-2048 cryptography. Signing private keys are never exposed to client devices.',
    },
    {
      id: 'channel-gate',
      question: 'Is joining the official channel required?',
      answer: `Yes. To protect service integrity, membership in ${OFFICIAL_CHANNEL_HANDLE} is verified before accessing protected account features.`,
    },
    {
      id: 'support',
      question: 'How do I reach support?',
      answer: `Use the Support quick action on this page to submit or track tickets, or open ${TELEGRAM_BOT_HANDLE} directly in Telegram.`,
    },
  ],
};

export function getSinglePageCopy(locale: AppLocale): SinglePageCopy {
  return locale === 'en' ? EN_COPY : FA_COPY;
}

export const MISSING_LEGAL_AND_CONTACT_ITEMS = [
  'Official support email address',
  'Official website URL',
  'Legal entity name, postal address, and governing law/jurisdiction',
  'Full lawyer-reviewed Terms & Conditions (refund exceptions, effective date)',
  'Full Privacy Policy (retention periods, data deletion contact / DPO)',
] as const;
