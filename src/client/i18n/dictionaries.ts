/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Typed Persian & English Shell Dictionaries — Phase 1.8.3 (Phase A)
 *
 * Both `fa` and `en` strictly satisfy `ShellDictionary` at compile time
 * and are verified by automated recursive key-parity tests.
 */

import type { AppLocale } from './locale';

export interface ShellDictionary {
  brand: {
    name: string;
    shortName: string;
    byline: string;
  };
  onboarding: {
    heading: string;
    subtitle: string;
    optionLabel: string;
    optionHint: string;
    footnote: string;
  };
  tabs: {
    home: string;
    subscription: string;
    devices: string;
    support: string;
    account: string;
  };
  routes: {
    orders: string;
    checkout: string;
    deviceDetail: string;
    ticketCreate: string;
    ticketDetail: string;
    trialHandoff: string;
    accountPairing: string;
    notifications: string;
    owner: string;
  };
  common: {
    back: string;
    close: string;
    cancel: string;
    confirm: string;
    retry: string;
    loading: string;
    offlineTitle: string;
    offlineDescription: string;
    errorTitle: string;
    errorDescription: string;
    openInTelegram: string;
    telegramOnlyTitle: string;
    telegramOnlyDescription: string;
    browserDevNotice: string;
    verifiedViaTelegram: string;
    guestStatus: string;
    connectedStatus: string;
    authenticatedStatus: string;
    unauthenticatedStatus: string;
    phasePreparedBadge: string;
  };
  home: {
    guestTitle: string;
    guestSubtitle: string;
    guestConnectCta: string;
    guestPlansCta: string;
    authenticatedTitle: string;
    authenticatedSubtitle: string;
    subscriptionCardTitle: string;
    subscriptionEmptyText: string;
    licenseCardTitle: string;
    licenseEmptyText: string;
    quickActionsTitle: string;
    actionConnectApp: string;
    actionManageSubscription: string;
    actionManageDevices: string;
    actionViewOrders: string;
    actionContactSupport: string;
    recentActivityTitle: string;
    recentActivityEmpty: string;
  };
  subscription: {
    title: string;
    subtitle: string;
    emptyTitle: string;
    emptyDescription: string;
    plansPreviewTitle: string;
    plansPreviewHint: string;
    viewOrdersCta: string;
    monthUnit: string;
    monthsUnit: string;
    deviceSingular: string;
    devicePlural: string;
    savePrefix: string;
  };
  devices: {
    title: string;
    subtitle: string;
    emptyTitle: string;
    emptyDescription: string;
    connectCta: string;
  };
  support: {
    title: string;
    subtitle: string;
    emptyTitle: string;
    emptyDescription: string;
    newRequestCta: string;
  };
  account: {
    title: string;
    identityTitle: string;
    telegramIdLabel: string;
    usernameLabel: string;
    statusLabel: string;
    connectionTitle: string;
    connectionNotLinked: string;
    connectionHint: string;
    connectCta: string;
    languageTitle: string;
    languageSubtitle: string;
    languageFa: string;
    languageEn: string;
    shortcutsTitle: string;
    ordersShortcut: string;
    ownerConsoleShortcut: string;
    ownerConsoleHint: string;
    closeMiniAppCta: string;
    closeConfirmTitle: string;
    closeConfirmDescription: string;
    browserCloseUnsupported: string;
  };
  secondaryShells: {
    ordersTitle: string;
    ordersDescription: string;
    pairingTitle: string;
    pairingDescription: string;
    pairingDeepLinkDetected: string;
    trialTitle: string;
    trialDescription: string;
    trialTokenDetected: string;
    notificationsTitle: string;
    notificationsDescription: string;
    ownerTitle: string;
    ownerUnauthorizedTitle: string;
    ownerUnauthorizedDescription: string;
    backToPrevious: string;
  };
}

export const shellDictionaries: Record<AppLocale, ShellDictionary> = {
  fa: {
    brand: {
      name: 'EDGE LICENSE CENTER',
      shortName: 'EDGE',
      byline: 'مرکز رسمی حساب و لایسنس EDGE by AMIRBTC',
    },
    onboarding: {
      heading: 'زبان خود را انتخاب کنید',
      subtitle: 'برای شروع، زبان نمایش مرکز لایسنس EDGE را مشخص کنید.',
      optionLabel: 'فارسی',
      optionHint: 'راست‌به‌چپ · فارسی',
      footnote: 'هر زمان می‌توانید زبان را از بخش حساب تغییر دهید.',
    },
    tabs: {
      home: 'خانه',
      subscription: 'اشتراک',
      devices: 'دستگاه‌ها',
      support: 'پشتیبانی',
      account: 'حساب',
    },
    routes: {
      orders: 'سفارش‌ها و پرداخت‌ها',
      checkout: 'پرداخت اشتراک',
      deviceDetail: 'جزئیات دستگاه',
      ticketCreate: 'درخواست پشتیبانی جدید',
      ticketDetail: 'جزئیات درخواست',
      trialHandoff: 'فعال‌سازی دوره آزمایشی',
      accountPairing: 'اتصال اپلیکیشن EDGE',
      notifications: 'اعلان‌ها',
      owner: 'کنسول مالک',
    },
    common: {
      back: 'بازگشت',
      close: 'بستن',
      cancel: 'انصراف',
      confirm: 'تأیید',
      retry: 'تلاش مجدد',
      loading: 'در حال آماده‌سازی حساب...',
      offlineTitle: 'اتصال اینترنت برقرار نیست',
      offlineDescription:
        'برای همگام‌سازی وضعیت اشتراک و دستگاه‌ها، اتصال اینترنت خود را بررسی کرده و دوباره تلاش کنید.',
      errorTitle: 'خطا در برقراری ارتباط',
      errorDescription:
        'دریافت اطلاعات حساب با مشکل مواجه شد. لطفاً چند لحظه بعد دوباره تلاش کنید.',
      openInTelegram: 'باز کردن در تلگرام',
      telegramOnlyTitle: 'ورود از طریق ربات رسمی تلگرام',
      telegramOnlyDescription:
        'برای مشاهده و مدیریت حساب، این مینی‌اپ را مستقیماً از داخل ربات @EDGE_LicenceBot در تلگرام باز کنید.',
      browserDevNotice: 'نمای توسعه مرورگر — بدون نشست احراز هویت‌شده تلگرام',
      verifiedViaTelegram: 'تأییدشده از طریق تلگرام',
      guestStatus: 'متصل نشده',
      connectedStatus: 'متصل',
      authenticatedStatus: 'حساب تلگرام فعال',
      unauthenticatedStatus: 'نیازمند ورود تلگرام',
      phasePreparedBadge: 'آماده اتصال در فاز بعدی',
    },
    home: {
      guestTitle: 'به مرکز لایسنس EDGE خوش آمدید',
      guestSubtitle:
        'اپلیکیشن اندروید EDGE خود را به این حساب تلگرام متصل کنید تا اشتراک، دستگاه‌ها و پشتیبانی را یکپارچه مدیریت کنید.',
      guestConnectCta: 'اتصال اپلیکیشن EDGE',
      guestPlansCta: 'مشاهده پلن‌ها',
      authenticatedTitle: 'حساب شما آماده اتصال است',
      authenticatedSubtitle:
        'هویت تلگرام شما تأیید شده است. هنوز هیچ نصب اندروید EDGE به این حساب متصل نشده است.',
      subscriptionCardTitle: 'وضعیت اشتراک',
      subscriptionEmptyText: 'هیچ اشتراک فعالی برای این حساب ثبت نشده است.',
      licenseCardTitle: 'لایسنس و دستگاه‌های متصل',
      licenseEmptyText: 'هنوز هیچ دستگاه یا لایسنسی به حساب شما متصل نشده است.',
      quickActionsTitle: 'دسترسی سریع',
      actionConnectApp: 'اتصال اپلیکیشن EDGE',
      actionManageSubscription: 'مدیریت اشتراک',
      actionManageDevices: 'مدیریت دستگاه‌ها',
      actionViewOrders: 'سفارش‌ها و پرداخت‌ها',
      actionContactSupport: 'تماس با پشتیبانی',
      recentActivityTitle: 'فعالیت‌های اخیر',
      recentActivityEmpty: 'هنوز رویدادی برای این حساب ثبت نشده است.',
    },
    subscription: {
      title: 'اشتراک و پلن‌ها',
      subtitle: 'تعرفه‌های رسمی دسترسی کامل به اپلیکیشن EDGE by AMIRBTC.',
      emptyTitle: 'اشتراک فعالی ثبت نشده است',
      emptyDescription:
        'جریان انتخاب پلن و ثبت سفارش در فاز تجاری متصل خواهد شد. تعرفه‌های رسمی زیر از منبع معتبر سیستم خوانده شده‌اند.',
      plansPreviewTitle: 'پلن‌های رسمی',
      plansPreviewHint: 'تسویه امن با Native USDC روی شبکه Polygon PoS',
      viewOrdersCta: 'مشاهده سفارش‌ها و پرداخت‌ها',
      monthUnit: 'ماهه',
      monthsUnit: 'ماهه',
      deviceSingular: 'دستگاه اندروید',
      devicePlural: 'دستگاه اندروید',
      savePrefix: 'صرفه‌جویی',
    },
    devices: {
      title: 'دستگاه‌های متصل',
      subtitle: 'مدیریت نصب‌های متصل‌شده EDGE Android و کنترل دسترسی هر دستگاه.',
      emptyTitle: 'هنوز دستگاهی متصل نشده است',
      emptyDescription:
        'پس از اتصال اپلیکیشن EDGE به حساب تلگرام خود، دستگاه‌های فعال شما در این بخش نمایش داده می‌شوند.',
      connectCta: 'اتصال اپلیکیشن EDGE',
    },
    support: {
      title: 'پشتیبانی',
      subtitle: 'ثبت درخواست و پیگیری پاسخ تیم پشتیبانی EDGE.',
      emptyTitle: 'درخواست پشتیبانی ثبت نشده است',
      emptyDescription:
        'در صورت نیاز به راهنمایی درباره اتصال اپلیکیشن، اشتراک یا لایسنس، می‌توانید درخواست جدید ثبت کنید.',
      newRequestCta: 'ثبت درخواست جدید',
    },
    account: {
      title: 'حساب و تنظیمات',
      identityTitle: 'هویت تلگرام',
      telegramIdLabel: 'شناسه تلگرام',
      usernameLabel: 'نام کاربری',
      statusLabel: 'وضعیت نشست',
      connectionTitle: 'اتصال اپلیکیشن EDGE',
      connectionNotLinked: 'هیچ نصب اندروید متصل نشده است',
      connectionHint:
        'اتصال امن از طریق کد یک‌بارمصرف در فاز بعدی فعال خواهد شد.',
      connectCta: 'مشاهده مسیر اتصال',
      languageTitle: 'زبان رابط کاربری',
      languageSubtitle: 'تغییر فوری جهت نمایش (راست‌به‌چپ / چپ‌به‌راست) و قالب اعداد.',
      languageFa: 'فارسی',
      languageEn: 'English',
      shortcutsTitle: 'ابزارهای حساب',
      ordersShortcut: 'سفارش‌ها و پرداخت‌ها',
      ownerConsoleShortcut: 'کنسول مدیریت مالک',
      ownerConsoleHint: 'صرفاً با احراز هویت مستقل سمت سرور',
      closeMiniAppCta: 'بستن مینی‌اپ',
      closeConfirmTitle: 'بستن مینی‌اپ EDGE؟',
      closeConfirmDescription:
        'در هر زمان می‌توانید دوباره از داخل ربات @EDGE_LicenceBot وارد حساب خود شوید.',
      browserCloseUnsupported:
        'بستن خودکار تنها در محیط مینی‌اپ تلگرام پشتیبانی می‌شود.',
    },
    secondaryShells: {
      ordersTitle: 'سفارش‌ها و پرداخت‌ها',
      ordersDescription:
        'فهرست سفارش‌ها، وضعیت تأیید پرداخت و رسیدهای رسمی شما پس از تکمیل فاز تجاری در اینجا نمایش داده می‌شود.',
      pairingTitle: 'اتصال اپلیکیشن EDGE Android',
      pairingDescription:
        'زیرساخت ناوبری و فضای نام امن اتصال حساب آماده است. منطق کد یک‌بارمصرف و تأیید سمت سرور در فاز اختصاصی اتصال پیاده‌سازی می‌شود.',
      pairingDeepLinkDetected: 'لینک اتصال معتبر شناسایی شد',
      trialTitle: 'فعال‌سازی دوره آزمایشی ۷۲ ساعته',
      trialDescription:
        'مسیر اختصاصی لینک دوره آزمایشی با فضای نام مستقل آماده است. اتصال به سرویس فعال‌سازی دوره آزمایشی در فاز B انجام می‌شود.',
      trialTokenDetected: 'توکن دست‌به‌دست دوره آزمایشی شناسایی شد',
      notificationsTitle: 'اعلان‌ها',
      notificationsDescription:
        'اعلان‌های وضعیت اشتراک، پرداخت و امنیت حساب در این بخش نمایش داده می‌شوند.',
      ownerTitle: 'کنسول مالک',
      ownerUnauthorizedTitle: 'دسترسی محدود به مالک سیستم',
      ownerUnauthorizedDescription:
        'این بخش تنها برای حساب‌هایی در دسترس است که نقش مدیریتی آن‌ها مستقیماً در سرور تأیید شده باشد.',
      backToPrevious: 'بازگشت به صفحه قبل',
    },
  },
  en: {
    brand: {
      name: 'EDGE LICENSE CENTER',
      shortName: 'EDGE',
      byline: 'Official Account & License Hub for EDGE by AMIRBTC',
    },
    onboarding: {
      heading: 'Choose your language',
      subtitle: 'Select your preferred language for EDGE License Center.',
      optionLabel: 'English',
      optionHint: 'Left-to-Right · English',
      footnote: 'You can change your language anytime in Account settings.',
    },
    tabs: {
      home: 'Home',
      subscription: 'Subscription',
      devices: 'Devices',
      support: 'Support',
      account: 'Account',
    },
    routes: {
      orders: 'Orders & Payments',
      checkout: 'Checkout',
      deviceDetail: 'Device Details',
      ticketCreate: 'New Support Request',
      ticketDetail: 'Request Details',
      trialHandoff: 'Trial Activation',
      accountPairing: 'Connect EDGE App',
      notifications: 'Notifications',
      owner: 'Owner Console',
    },
    common: {
      back: 'Back',
      close: 'Close',
      cancel: 'Cancel',
      confirm: 'Confirm',
      retry: 'Try Again',
      loading: 'Preparing your account...',
      offlineTitle: 'You appear to be offline',
      offlineDescription:
        'Check your internet connection and try again to sync your subscription and devices.',
      errorTitle: 'Unable to reach service',
      errorDescription:
        'We could not load your account right now. Please try again in a moment.',
      openInTelegram: 'Open in Telegram',
      telegramOnlyTitle: 'Launch via Official Telegram Bot',
      telegramOnlyDescription:
        'To access your account, open this Mini App directly inside @EDGE_LicenceBot in Telegram.',
      browserDevNotice: 'Browser development view — no authenticated Telegram session',
      verifiedViaTelegram: 'Verified via Telegram',
      guestStatus: 'Not Connected',
      connectedStatus: 'Connected',
      authenticatedStatus: 'Telegram Account Active',
      unauthenticatedStatus: 'Telegram Sign-In Required',
      phasePreparedBadge: 'Ready for next phase',
    },
    home: {
      guestTitle: 'Welcome to EDGE License Center',
      guestSubtitle:
        'Connect your EDGE Android app to this Telegram account to manage subscriptions, devices, and support in one place.',
      guestConnectCta: 'Connect EDGE App',
      guestPlansCta: 'Explore Plans',
      authenticatedTitle: 'Ready to connect EDGE',
      authenticatedSubtitle:
        'Your Telegram identity is verified. No EDGE Android installation is linked to this account yet.',
      subscriptionCardTitle: 'Subscription Overview',
      subscriptionEmptyText: 'No active subscription is linked to this account yet.',
      licenseCardTitle: 'License & Bound Devices',
      licenseEmptyText: 'No EDGE device or license is bound to your account yet.',
      quickActionsTitle: 'Quick Actions',
      actionConnectApp: 'Connect EDGE App',
      actionManageSubscription: 'Manage Subscription',
      actionManageDevices: 'Manage Devices',
      actionViewOrders: 'View Orders',
      actionContactSupport: 'Contact Support',
      recentActivityTitle: 'Recent Activity',
      recentActivityEmpty: 'No recent account activity yet.',
    },
    subscription: {
      title: 'Subscription & Plans',
      subtitle: 'Official full-access plans for EDGE by AMIRBTC.',
      emptyTitle: 'No active subscription',
      emptyDescription:
        'Plan selection and order checkout will connect in the commercial phase. Official pricing below is loaded directly from the authoritative catalog.',
      plansPreviewTitle: 'Official Plans',
      plansPreviewHint: 'Settled securely via Polygon PoS Native USDC',
      viewOrdersCta: 'View Orders & Payments',
      monthUnit: 'Month',
      monthsUnit: 'Months',
      deviceSingular: 'Android device',
      devicePlural: 'Android devices',
      savePrefix: 'Save',
    },
    devices: {
      title: 'Connected Devices',
      subtitle: 'Manage linked EDGE Android installations and control device access.',
      emptyTitle: 'No devices connected yet',
      emptyDescription:
        'Once you connect your EDGE Android app to this Telegram account, your linked devices will appear here.',
      connectCta: 'Connect EDGE App',
    },
    support: {
      title: 'Support',
      subtitle: 'Submit requests and track replies from the EDGE support team.',
      emptyTitle: 'No support requests yet',
      emptyDescription:
        'Need help with app pairing, billing, or licenses? You can open a new support request anytime.',
      newRequestCta: 'Create Support Request',
    },
    account: {
      title: 'Account & Settings',
      identityTitle: 'Telegram Identity',
      telegramIdLabel: 'Telegram ID',
      usernameLabel: 'Username',
      statusLabel: 'Session Status',
      connectionTitle: 'EDGE App Connection',
      connectionNotLinked: 'No Android installation linked',
      connectionHint:
        'Secure one-time code pairing will be enabled in the dedicated pairing phase.',
      connectCta: 'View Connection Path',
      languageTitle: 'Interface Language',
      languageSubtitle: 'Switches text direction (RTL / LTR) and localized formats immediately.',
      languageFa: 'فارسی',
      languageEn: 'English',
      shortcutsTitle: 'Account Tools',
      ordersShortcut: 'Orders & Payments',
      ownerConsoleShortcut: 'Owner Console',
      ownerConsoleHint: 'Independently verified on the server',
      closeMiniAppCta: 'Close Mini App',
      closeConfirmTitle: 'Close EDGE Mini App?',
      closeConfirmDescription:
        'You can return to your account anytime from @EDGE_LicenceBot in Telegram.',
      browserCloseUnsupported:
        'Closing automatically is only available inside the Telegram Mini App container.',
    },
    secondaryShells: {
      ordersTitle: 'Orders & Payments',
      ordersDescription:
        'Your order history, payment confirmation progress, and official receipts will appear here in the commercial phase.',
      pairingTitle: 'Connect EDGE Android App',
      pairingDescription:
        'Navigation and isolated pairing namespaces are prepared. One-time code generation and atomic server claim will be implemented in the pairing phase.',
      pairingDeepLinkDetected: 'Valid pairing deep link detected',
      trialTitle: '72-Hour Trial Activation',
      trialDescription:
        'The dedicated Trial deep-link route and isolated namespace are prepared. Live Trial activation wiring happens in Phase B.',
      trialTokenDetected: 'Trial handoff token detected',
      notificationsTitle: 'Notifications',
      notificationsDescription:
        'Subscription, payment, and security notices for your account will appear here.',
      ownerTitle: 'Owner Console',
      ownerUnauthorizedTitle: 'Restricted to Authorized Owner',
      ownerUnauthorizedDescription:
        'This section requires server-verified owner or administrative privileges.',
      backToPrevious: 'Back to Previous Screen',
    },
  },
};

export function getShellDictionary(locale: AppLocale): ShellDictionary {
  return shellDictionaries[locale];
}
