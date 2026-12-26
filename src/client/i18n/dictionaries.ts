/**
 * EDGE LICENSE CENTER by AMIRBTC (@EDGE_LicenceBot)
 * Typed Persian & English Shell Dictionaries — Phase 1.8.3 / 1.8.3.6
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
  channelGate: {
    title: string;
    checkingTitle: string;
    checkingDescription: string;
    requiredBadge: string;
    channelLabel: string;
    description: string;
    notMemberNotice: string;
    unavailableTitle: string;
    unavailableDescription: string;
    joinChannelCta: string;
    verifyCta: string;
    retryVerifyCta: string;
    verifyingLabel: string;
    stillNotMemberFeedback: string;
    unavailableFeedback: string;
    footnote: string;
  };
  tabs: {
    home: string;
    subscription: string;
    devices: string;
    support: string;
    account: string;
  };
  navTabs: {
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
    settings: string;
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
    copy: string;
    copied: string;
    versionLabel: string;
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
    proBadge: string;
    freeBadge: string;
    telegramPremiumLabel: string;
    connectedBannerTitle: string;
    unlinkedBannerTitle: string;
    unlinkedBannerBody: string;
    activeSubLabel: string;
    pendingSubLabel: string;
    expiredSubLabel: string;
    freeSubLabel: string;
    expiresLabel: string;
    remainingDaysUnit: string;
    deviceQuotaLabel: string;
    lastConnectionLabel: string;
    noDevicesBound: string;
    notificationsLabel: string;
    unreadLabel: string;
    renewCta: string;
    upgradeCta: string;
    completeOrderCta: string;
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
    recommendedBadge: string;
    bestValueBadge: string;
    popularBadge: string;
    starterBadge: string;
    prevPlanLabel: string;
    nextPlanLabel: string;
    carouselHint: string;
    purchaseCta: string;
    renewCta: string;
    activePlanBanner: string;
    pendingOrderBanner: string;
    expiredPlanBanner: string;
    featureRsa: string;
    featurePolygon: string;
    featureSupport: string;
    senderWalletLabel: string;
    senderWalletPlaceholder: string;
    senderWalletError: string;
    walletHintOptional: string;
    walletHintRequired: string;
    checkoutTitle: string;
    exactPayableLabel: string;
    destinationWalletLabel: string;
    usdcContractLabel: string;
    txHashLabel: string;
    txHashPlaceholder: string;
    submitTxCta: string;
    txSubmitting: string;
    txSuccessDryRun: string;
    txSuccessLive: string;
    authRequiredCheckout: string;
    noOrderYet: string;
  };
  devices: {
    title: string;
    subtitle: string;
    emptyTitle: string;
    emptyDescription: string;
    connectCta: string;
    slotsUsedLabel: string;
    activeStatus: string;
    inactiveStatus: string;
    lastSeenLabel: string;
    androidLabel: string;
    appVersionLabel: string;
    currentDeviceNote: string;
    unlinkCta: string;
    unlinkConfirmTitle: string;
    unlinkConfirmDescription: string;
    unlinkSuccess: string;
    pairNotice: string;
  };
  notifications: {
    title: string;
    subtitle: string;
    allTab: string;
    subscriptionTab: string;
    paymentTab: string;
    deviceTab: string;
    supportTab: string;
    systemTab: string;
    unreadBadge: string;
    markReadLocal: string;
    markAllReadLocal: string;
    localReadNotice: string;
    emptyTitle: string;
    emptyDescription: string;
    openAction: string;
  };
  support: {
    title: string;
    subtitle: string;
    emptyTitle: string;
    emptyDescription: string;
    newRequestCta: string;
    myTicketsTitle: string;
    categoryLabel: string;
    categoryNote: string;
    categories: {
      subscription: string;
      payment: string;
      devices: string;
      technical: string;
      other: string;
    };
    priorityLabel: string;
    priorities: {
      low: string;
      normal: string;
      high: string;
      urgent: string;
    };
    subjectLabel: string;
    subjectPlaceholder: string;
    messageLabel: string;
    messagePlaceholder: string;
    relatedOrderLabel: string;
    noOrderOption: string;
    attachmentsLabel: string;
    attachmentsUnavailable: string;
    submitCta: string;
    submitting: string;
    submitSuccess: string;
    statuses: {
      open: string;
      in_progress: string;
      resolved: string;
      closed: string;
    };
    initialMessageHeading: string;
    adminReplyHeading: string;
    awaitingReplyText: string;
    followUpUnavailable: string;
    authRequiredText: string;
  };
  account: {
    title: string;
    identityTitle: string;
    telegramIdLabel: string;
    usernameLabel: string;
    statusLabel: string;
    languageCodeLabel: string;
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
    settingsButtonLabel: string;
    settingsTitle: string;
    themeTitle: string;
    themeSubtitle: string;
    themes: {
      dark: string;
      light: string;
      system: string;
    };
    legalTitle: string;
    termsTitle: string;
    termsBody: string;
    privacyTitle: string;
    privacyBody: string;
    aboutTitle: string;
    aboutBody: string;
    contactTitle: string;
    contactBody: string;
    appVersionLabel: string;
    appVersionValue: string;
  };
  orders: {
    title: string;
    subtitle: string;
    searchPlaceholder: string;
    ordersHeading: string;
    paymentsHeading: string;
    emptyOrders: string;
    emptyPayments: string;
    submitTxAction: string;
    txCountLabel: string;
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
  trial: {
    heroLabel: string;
    heroTitle: string;
    heroSubtitle: string;
    tokenDetected: string;
    channelRequirement: string;
    policyNote: string;
    missingStartParamHint: string;
    activateCta: string;
    activatingCta: string;
    activatingHint: string;
    successStatus: string;
    recoveredStatus: string;
    successTitle: string;
    recoveredNotice: string;
    activationIdLabel: string;
    startsAtLabel: string;
    expiresAtLabel: string;
    deviceLabel: string;
    receiptTitle: string;
    receiptHint: string;
    copyReceiptCta: string;
    copiedReceiptFeedback: string;
    viewPlansCta: string;
    contactSupportCta: string;
    retryCta: string;
    recheckMembershipCta: string;
    alreadyUsedTitle: string;
    alreadyUsedDescription: string;
    handoffInvalidTitle: string;
    handoffInvalidDescription: string;
    outsideTelegramTitle: string;
    outsideTelegramDescription: string;
    outsideTelegramAction: string;
    channelRequiredTitle: string;
    channelRequiredDescription: string;
    authErrorTitle: string;
    authErrorDescription: string;
    serviceUnavailableTitle: string;
    serviceUnavailableDescription: string;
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
      footnote: 'هر زمان می‌توانید زبان را از فوتر پایین صفحه تغییر دهید.',
    },
    channelGate: {
      title: 'عضویت در کانال رسمی الزامی است',
      checkingTitle: 'در حال بررسی عضویت کانال...',
      checkingDescription: 'در حال تأیید عضویت شما در کانال رسمی @AMIR_BTC_2024 هستیم.',
      requiredBadge: 'دسترسی محدود به اعضا',
      channelLabel: 'کانال رسمی تلگرام',
      description:
        'برای محافظت از سرویس و دسترسی به اشتراک‌ها، لایسنس‌ها، دوره آزمایشی و اتصال حساب، ابتدا عضو کانال رسمی AMIRBTC شوید.',
      notMemberNotice: 'تا زمانی که عضویت شما تأیید نشود، بخش‌های پنل و امکانات مینی‌اپ در دسترس نخواهد بود.',
      unavailableTitle: 'بررسی عضویت موقتاً در دسترس نیست',
      unavailableDescription:
        'در حال حاضر به دلیل خطای موقت ارتباط با تلگرام، تأیید عضویت شما در @AMIR_BTC_2024 انجام نشد. لطفاً پس از اطمینان از عضویت، دوباره بررسی کنید.',
      joinChannelCta: 'عضویت در @AMIR_BTC_2024',
      verifyCta: 'بررسی عضویت',
      retryVerifyCta: 'تلاش مجدد بررسی عضویت',
      verifyingLabel: 'در حال استعلام زنده...',
      stillNotMemberFeedback:
        'عضویت شما در کانال @AMIR_BTC_2024 هنوز تأیید نشده است. ابتدا عضو کانال شوید و سپس دوباره دکمه بررسی را بزنید.',
      unavailableFeedback:
        'سرویس استعلام عضویت موقتاً پاسخ نداد. چند لحظه بعد دوباره دکمه بررسی را لمس کنید.',
      footnote: 'تأیید عضویت به‌صورت زنده و ایمن روی سرور انجام می‌شود.',
    },
    tabs: {
      home: 'خانه',
      subscription: 'اشتراک',
      devices: 'دستگاه‌ها',
      support: 'پشتیبانی',
      account: 'حساب',
    },
    navTabs: {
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
      settings: 'تنظیمات',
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
      copy: 'کپی',
      copied: 'کپی شد',
      versionLabel: 'نسخه مینی‌اپ',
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
      proBadge: 'PRO',
      freeBadge: 'FREE',
      telegramPremiumLabel: 'Telegram Premium',
      connectedBannerTitle: 'اپلیکیشن EDGE متصل است',
      unlinkedBannerTitle: 'اپلیکیشن EDGE هنوز متصل نشده است',
      unlinkedBannerBody: 'برای همگام‌سازی خودکار لایسنس، اپلیکیشن اندروید را متصل کنید.',
      activeSubLabel: 'اشتراک فعال',
      pendingSubLabel: 'در انتظار تأیید پرداخت',
      expiredSubLabel: 'اشتراک منقضی‌شده',
      freeSubLabel: 'حساب رایگان',
      expiresLabel: 'انقضا',
      remainingDaysUnit: 'روز باقی‌مانده',
      deviceQuotaLabel: 'سهمیه دستگاه‌ها',
      lastConnectionLabel: 'آخرین اتصال',
      noDevicesBound: 'بدون دستگاه متصل',
      notificationsLabel: 'مرکز اعلان‌ها',
      unreadLabel: 'خوانده‌نشده',
      renewCta: 'تمدید اشتراک',
      upgradeCta: 'ارتقا به PRO',
      completeOrderCta: 'تکمیل پرداخت',
    },
    subscription: {
      title: 'اشتراک و پلن‌ها',
      subtitle: 'تعرفه‌های رسمی دسترسی کامل به اپلیکیشن EDGE by AMIRBTC.',
      emptyTitle: 'اشتراک فعالی ثبت نشده است',
      emptyDescription:
        'پلن مورد نظر خود را از کارت‌های زیر انتخاب کرده و پرداخت امن Native USDC را ثبت کنید.',
      plansPreviewTitle: 'پلن‌های رسمی',
      plansPreviewHint: 'تسویه امن با Native USDC روی شبکه Polygon PoS',
      viewOrdersCta: 'مشاهده سفارش‌ها و پرداخت‌ها',
      monthUnit: 'ماهه',
      monthsUnit: 'ماهه',
      deviceSingular: 'دستگاه اندروید',
      devicePlural: 'دستگاه اندروید',
      savePrefix: 'صرفه‌جویی',
      recommendedBadge: 'پیشنهادی',
      bestValueBadge: 'بهترین ارزش',
      popularBadge: 'محبوب',
      starterBadge: 'شروع سریع',
      prevPlanLabel: 'پلن قبلی',
      nextPlanLabel: 'پلن بعدی',
      carouselHint: 'کارت‌ها را به چپ و راست بکشید یا از دکمه‌ها استفاده کنید',
      purchaseCta: 'خرید اشتراک',
      renewCta: 'تمدید اشتراک',
      activePlanBanner: 'اشتراک PRO شما فعال است',
      pendingOrderBanner: 'سفارش باز در انتظار ثبت یا تأیید TxID دارید',
      expiredPlanBanner: 'اشتراک قبلی شما منقضی شده است؛ همین حالا تمدید کنید',
      featureRsa: 'امضای دیجیتال آفلاین RSA-2048',
      featurePolygon: 'تسویه مستقیم Polygon PoS USDC',
      featureSupport: 'پشتیبانی مستقیم داخل مینی‌اپ',
      senderWalletLabel: 'آدرس کیف پول مبدأ شما در Polygon PoS (اختیاری در DRY_RUN)',
      senderWalletPlaceholder: '0x... (۴۲ کاراکتر)',
      senderWalletError: 'آدرس کیف پول Polygon باید دقیقاً ۴۲ کاراکتر و با 0x شروع شود.',
      walletHintOptional: 'در حالت فعلی اختیاری است؛ برای حفاظت ضد Front-Running پیشنهاد می‌شود.',
      walletHintRequired: 'در حالت LIVE وارد کردن آدرس مبدأ الزامی است.',
      checkoutTitle: 'تسویه امن سفارش',
      exactPayableLabel: 'مبلغ دقیق قابل پرداخت',
      destinationWalletLabel: 'کیف پول مقصد AMIRBTC',
      usdcContractLabel: 'قرارداد Native USDC (Polygon)',
      txHashLabel: 'هش تراکنش (TxID)',
      txHashPlaceholder: '0x...',
      submitTxCta: 'ثبت هش تراکنش',
      txSubmitting: 'در حال ثبت TxID...',
      txSuccessDryRun:
        'درخواست در حالت آزمایشی ثبت شد. این عملیات به معنی تأیید تراکنش در شبکه بلاکچین یا فعال‌سازی اشتراک نیست.',
      txSuccessLive: 'هش تراکنش با موفقیت در صف تأیید آن‌چین Polygon قرار گرفت.',
      authRequiredCheckout: 'برای ثبت سفارش واقعی، مینی‌اپ را از ربات @EDGE_LicenceBot باز کنید.',
      noOrderYet: 'ابتدا یکی از پلن‌ها را انتخاب کنید.',
    },
    devices: {
      title: 'دستگاه‌های متصل',
      subtitle: 'مدیریت نصب‌های متصل‌شده EDGE Android و کنترل دسترسی هر دستگاه.',
      emptyTitle: 'هنوز دستگاهی متصل نشده است',
      emptyDescription:
        'پس از اتصال اپلیکیشن EDGE به حساب تلگرام خود، دستگاه‌های فعال شما در این بخش نمایش داده می‌شوند.',
      connectCta: 'اتصال اپلیکیشن EDGE',
      slotsUsedLabel: 'ظرفیت استفاده‌شده',
      activeStatus: 'فعال',
      inactiveStatus: 'غیرفعال',
      lastSeenLabel: 'آخرین اتصال',
      androidLabel: 'اندروید',
      appVersionLabel: 'نسخه اپ',
      currentDeviceNote: 'تشخیص دقیق دستگاه فعلی تنها داخل اپلیکیشن اندروید EDGE انجام می‌شود.',
      unlinkCta: 'لغو اتصال دستگاه',
      unlinkConfirmTitle: 'لغو اتصال این دستگاه؟',
      unlinkConfirmDescription:
        'دسترسی این نصب اندروید بلافاصله لغو می‌شود و یک ظرفیت دستگاه آزاد خواهد شد.',
      unlinkSuccess: 'اتصال دستگاه با موفقیت لغو شد.',
      pairNotice: 'فعال‌سازی اتصال خودکار از طریق اپلیکیشن اندروید در فاز اختصاصی اتصال انجام می‌شود.',
    },
    notifications: {
      title: 'مرکز اعلان‌ها',
      subtitle: 'اطلاعیه‌های رسمی اشتراک، پرداخت، دستگاه‌ها و تیکت‌های پشتیبانی.',
      allTab: 'همه',
      subscriptionTab: 'اشتراک',
      paymentTab: 'پرداخت',
      deviceTab: 'دستگاه',
      supportTab: 'پشتیبانی',
      systemTab: 'سیستم',
      unreadBadge: 'جدید',
      markReadLocal: 'علامت‌گذاری به‌عنوان خوانده‌شده',
      markAllReadLocal: 'خوانده‌شدن همه در این دستگاه',
      localReadNotice:
        'وضعیت خوانده‌شدن موقتاً روی این دستگاه ذخیره می‌شود؛ همگام‌سازی سرور در حال توسعه است.',
      emptyTitle: 'اعلانی ثبت نشده است',
      emptyDescription: 'رویدادهای واقعی حساب، پرداخت‌ها و پاسخ‌های پشتیبانی اینجا ظاهر می‌شوند.',
      openAction: 'مشاهده بخش مرتبط',
    },
    support: {
      title: 'پشتیبانی',
      subtitle: 'ثبت درخواست و پیگیری پاسخ تیم پشتیبانی EDGE.',
      emptyTitle: 'درخواست پشتیبانی ثبت نشده است',
      emptyDescription:
        'در صورت نیاز به راهنمایی درباره اتصال اپلیکیشن، اشتراک یا لایسنس، می‌توانید درخواست جدید ثبت کنید.',
      newRequestCta: 'ثبت درخواست جدید',
      myTicketsTitle: 'درخواست‌های من',
      categoryLabel: 'دسته‌بندی',
      categoryNote: 'عنوان دسته‌بندی همراه موضوع تیکت برای تیم پشتیبانی ثبت می‌شود.',
      categories: {
        subscription: 'اشتراک و لایسنس',
        payment: 'پرداخت و TxID',
        devices: 'دستگاه و اتصال',
        technical: 'مشکل فنی',
        other: 'سایر موارد',
      },
      priorityLabel: 'اولویت',
      priorities: {
        low: 'کم',
        normal: 'معمولی',
        high: 'بالا',
        urgent: 'فوری',
      },
      subjectLabel: 'موضوع درخواست',
      subjectPlaceholder: 'مثلاً: تأیید پرداخت یا راهنمای انتقال دستگاه',
      messageLabel: 'توضیحات کامل',
      messagePlaceholder: 'جزئیات کامل درخواست خود را بنویسید...',
      relatedOrderLabel: 'سفارش مرتبط (اختیاری)',
      noOrderOption: 'بدون انتخاب سفارش',
      attachmentsLabel: 'پیوست فایل',
      attachmentsUnavailable: 'ارسال فایل پیوست نیازمند تکمیل سرویس ذخیره‌سازی بک‌اند است.',
      submitCta: 'ارسال درخواست پشتیبانی',
      submitting: 'در حال ثبت درخواست...',
      submitSuccess: 'درخواست پشتیبانی شما با کد پیگیری ثبت شد.',
      statuses: {
        open: 'باز',
        in_progress: 'در حال بررسی',
        resolved: 'پاسخ‌داده‌شده',
        closed: 'بسته',
      },
      initialMessageHeading: 'پیام شما',
      adminReplyHeading: 'پاسخ تیم پشتیبانی EDGE',
      awaitingReplyText: 'در انتظار پاسخ تیم پشتیبانی.',
      followUpUnavailable: 'ارسال پاسخ پیگیری و بازگشایی مجدد نیازمند اندپوینت بک‌اند است.',
      authRequiredText: 'برای ثبت یا مشاهده تیکت‌ها از طریق @EDGE_LicenceBot وارد شوید.',
    },
    account: {
      title: 'حساب و تنظیمات',
      identityTitle: 'هویت تلگرام',
      telegramIdLabel: 'شناسه تلگرام',
      usernameLabel: 'نام کاربری',
      statusLabel: 'وضعیت نشست',
      languageCodeLabel: 'زبان تلگرام',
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
      settingsButtonLabel: 'تنظیمات',
      settingsTitle: 'تنظیمات و اطلاعات برنامه',
      themeTitle: 'تم نمایش',
      themeSubtitle: 'انتخاب بین ظاهر Obsidian Glass تیره، روشن یا همگام با سیستم.',
      themes: {
        dark: 'تیره',
        light: 'روشن',
        system: 'سیستم',
      },
      legalTitle: 'اطلاعات و قوانین',
      termsTitle: 'قوانین و شرایط استفاده',
      termsBody:
        'تمام لایسنس‌های EDGE با امضای رمزنگاری RSA-2048 صادر می‌شوند و صرفاً برای تعداد دستگاه مجاز هر پلن معتبر هستند.',
      privacyTitle: 'حریم خصوصی',
      privacyBody:
        'هویت تلگرام شما فقط با امضای رمزنگاری تلگرام تأیید می‌شود. هیچ کلید خصوصی یا اطلاعات حساسی روی دستگاه دیگران ذخیره نمی‌شود.',
      aboutTitle: 'درباره AMIRBTC',
      aboutBody:
        'EDGE LICENSE CENTER پلتفرم رسمی مدیریت حساب، اشتراک و لایسنس مجموعه AMIRBTC است.',
      contactTitle: 'ارتباط رسمی',
      contactBody: 'ربات رسمی پشتیبانی و صدور لایسنس: @EDGE_LicenceBot',
      appVersionLabel: 'نسخه رابط کاربری',
      appVersionValue: '1.8.3.6 Obsidian',
    },
    orders: {
      title: 'سفارش‌ها و پرداخت‌ها',
      subtitle: 'سوابق کامل سفارش‌های USDC و وضعیت تأیید آن‌چین.',
      searchPlaceholder: 'جستجو با کد سفارش یا TxID...',
      ordersHeading: 'سفارش‌های من',
      paymentsHeading: 'تراکنش‌های ثبت‌شده',
      emptyOrders: 'هنوز سفارشی ثبت نشده است.',
      emptyPayments: 'هنوز تراکنشی ثبت نشده است.',
      submitTxAction: 'ثبت / بررسی TxID',
      txCountLabel: 'تراکنش',
    },
    secondaryShells: {
      ordersTitle: 'سفارش‌ها و پرداخت‌ها',
      ordersDescription:
        'فهرست سفارش‌ها، وضعیت تأیید پرداخت و رسیدهای رسمی شما در این بخش نمایش داده می‌شود.',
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
    trial: {
      heroLabel: 'دوره آزمایشی رایگان ۷۲ ساعته',
      heroTitle: 'فعال‌سازی دوره آزمایشی EDGE',
      heroSubtitle:
        'دسترسی کامل ۷۲ ساعته برای یک دستگاه اندروید، تأییدشده با هویت تلگرام و رسید رمزنگاری RSA-2048.',
      tokenDetected: 'توکن دست‌به‌دست اندروید آماده بررسی است',
      channelRequirement: 'پیشنیاز عضویت: کانال رسمی @AMIR_BTC_2024',
      policyNote:
        'هر حساب تلگرام و هر دستگاه اندروید تنها یک‌بار امکان استفاده از دوره آزمایشی ۷۲ ساعته را دارد.',
      missingStartParamHint:
        'اگر این صفحه را مستقیم باز کرده‌اید، برای ارسال توکن دستگاه، دوره آزمایشی را از داخل اپلیکیشن اندروید EDGE اجرا کنید.',
      activateCta: 'فعال‌سازی دوره آزمایشی رایگان',
      activatingCta: 'در حال بررسی عضویت و فعال‌سازی...',
      activatingHint:
        'در حال دریافت تأییدیه عضویت کانال و ثبت رسید رمزنگاری روی سرویس Serverless...',
      successStatus: 'دوره آزمایشی فعال شد',
      recoveredStatus: 'دوره آزمایشی فعال بازیابی شد',
      successTitle: 'دوره آزمایشی ۷۲ ساعته شما فعال است',
      recoveredNotice:
        'دوره آزمایشی فعال قبلی همین حساب و دستگاه بدون افزایش زمان باقی‌مانده بازیابی شد.',
      activationIdLabel: 'شناسه فعال‌سازی',
      startsAtLabel: 'شروع دوره',
      expiresAtLabel: 'انقضای دوره',
      deviceLabel: 'اثرانگشت دستگاه',
      receiptTitle: 'رسید امضاشده RSA-2048',
      receiptHint:
        'این رسید منحصراً به دستگاه اندروید شما متصل است و در اپلیکیشن EDGE بررسی می‌شود.',
      copyReceiptCta: 'کپی رسید فعال‌سازی',
      copiedReceiptFeedback: 'رسید دوره آزمایشی کپی شد',
      viewPlansCta: 'مشاهده پلن‌های PRO',
      contactSupportCta: 'تماس با پشتیبانی',
      retryCta: 'تلاش مجدد',
      recheckMembershipCta: 'بررسی مجدد عضویت',
      alreadyUsedTitle: 'دوره آزمایشی قبلاً استفاده شده است',
      alreadyUsedDescription:
        'برای این حساب تلگرام یا این دستگاه اندروید قبلاً دوره آزمایشی صادر شده یا به پایان رسیده است. برای ادامه استفاده، یکی از پلن‌های رسمی PRO را تهیه کنید.',
      handoffInvalidTitle: 'لینک دست‌به‌دست اندروید معتبر نیست یا منقضی شده است',
      handoffInvalidDescription:
        'توکن یک‌بارمصرف دست‌به‌دست اپلیکیشن اندروید (دارای اعتبار ۵ دقیقه‌ای) منقضی شده، قبلاً مصرف شده یا ارسال نشده است. به اپلیکیشن اندروید EDGE برگردید و دوباره شروع دوره آزمایشی را بزنید.',
      outsideTelegramTitle: 'اجرا فقط داخل مینی‌اپ تلگرام مجاز است',
      outsideTelegramDescription:
        'برای حفظ امنیت و جلوگیری از جعل هویت، فعال‌سازی دوره آزمایشی تنها با نشست معتبر تلگرام و پل Serverless در ربات @EDGE_LicenceBot انجام می‌شود.',
      outsideTelegramAction: 'باز کردن در @EDGE_LicenceBot',
      channelRequiredTitle: 'نیازمند عضویت در کانال @AMIR_BTC_2024',
      channelRequiredDescription:
        'برای دریافت تأییدیه تک‌مصرفی دوره آزمایشی، ابتدا عضو کانال رسمی @AMIR_BTC_2024 شوید و سپس دوباره بررسی کنید.',
      authErrorTitle: 'احراز هویت تلگرام تأیید نشد',
      authErrorDescription:
        'اطلاعات نشست تلگرام معتبر یا تازه نیست. مینی‌اپ را ببندید و دوباره از ربات رسمی @EDGE_LicenceBot یا اپلیکیشن اندروید باز کنید.',
      serviceUnavailableTitle: 'سرویس موقتاً در دسترس نیست',
      serviceUnavailableDescription:
        'برقراری ارتباط با سرور تأییدیه یا سرویس Serverless انجام نشد. اتصال اینترنت را بررسی کرده و چند لحظه بعد دوباره تلاش کنید.',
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
      footnote: 'You can change your language anytime in the footer.',
    },
    channelGate: {
      title: 'Official Channel Membership Required',
      checkingTitle: 'Checking channel membership...',
      checkingDescription: 'Verifying your membership in @AMIR_BTC_2024 on the server.',
      requiredBadge: 'Members Only',
      channelLabel: 'Official Telegram Channel',
      description:
        'To protect service integrity and unlock subscriptions, licenses, trial activation, and app pairing, join the official AMIRBTC channel first.',
      notMemberNotice: 'Mini App features remain locked until your channel membership is confirmed.',
      unavailableTitle: 'Membership Verification Temporarily Unavailable',
      unavailableDescription:
        'We could not verify your @AMIR_BTC_2024 membership right now due to a temporary Telegram API issue. Make sure you have joined and try again.',
      joinChannelCta: 'Join @AMIR_BTC_2024',
      verifyCta: 'Verify Membership',
      retryVerifyCta: 'Try Verification Again',
      verifyingLabel: 'Verifying live status...',
      stillNotMemberFeedback:
        'Your membership in @AMIR_BTC_2024 was not confirmed yet. Join the channel first, then tap Verify Membership.',
      unavailableFeedback:
        'Live membership verification is temporarily unavailable. Please try again in a moment.',
      footnote: 'Membership is verified strictly on the server via Telegram.',
    },
    tabs: {
      home: 'Home',
      subscription: 'Subscription',
      devices: 'Devices',
      support: 'Support',
      account: 'Account',
    },
    navTabs: {
      home: 'Home',
      subscription: 'Plans',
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
      settings: 'Settings',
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
      copy: 'Copy',
      copied: 'Copied',
      versionLabel: 'App Version',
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
      proBadge: 'PRO',
      freeBadge: 'FREE',
      telegramPremiumLabel: 'Telegram Premium',
      connectedBannerTitle: 'EDGE App Connected',
      unlinkedBannerTitle: 'EDGE App Not Connected',
      unlinkedBannerBody: 'Link your Android installation to keep license entitlements in sync.',
      activeSubLabel: 'Active Plan',
      pendingSubLabel: 'Awaiting Payment Verification',
      expiredSubLabel: 'Subscription Expired',
      freeSubLabel: 'Free Account',
      expiresLabel: 'Expires',
      remainingDaysUnit: 'days left',
      deviceQuotaLabel: 'Device Allowance',
      lastConnectionLabel: 'Last Connection',
      noDevicesBound: 'No bound devices',
      notificationsLabel: 'Notification Center',
      unreadLabel: 'unread',
      renewCta: 'Renew Plan',
      upgradeCta: 'Upgrade to PRO',
      completeOrderCta: 'Complete Payment',
    },
    subscription: {
      title: 'Subscription & Plans',
      subtitle: 'Official full-access plans for EDGE by AMIRBTC.',
      emptyTitle: 'No active subscription',
      emptyDescription:
        'Choose an official plan below to create a verified Polygon PoS USDC order.',
      plansPreviewTitle: 'Official Plans',
      plansPreviewHint: 'Settled securely via Polygon PoS Native USDC',
      viewOrdersCta: 'View Orders & Payments',
      monthUnit: 'Month',
      monthsUnit: 'Months',
      deviceSingular: 'Android device',
      devicePlural: 'Android devices',
      savePrefix: 'Save',
      recommendedBadge: 'Recommended',
      bestValueBadge: 'Best Value',
      popularBadge: 'Popular',
      starterBadge: 'Starter',
      prevPlanLabel: 'Previous plan',
      nextPlanLabel: 'Next plan',
      carouselHint: 'Swipe cards horizontally or use arrows to compare plans',
      purchaseCta: 'Select & Purchase',
      renewCta: 'Renew Plan',
      activePlanBanner: 'Your PRO subscription is active',
      pendingOrderBanner: 'You have an open order awaiting TxID submission or verification',
      expiredPlanBanner: 'Your previous subscription has expired — renew below',
      featureRsa: 'Offline RSA-2048 signed license validation',
      featurePolygon: 'Polygon PoS Native USDC settlement',
      featureSupport: 'Direct Mini App support center',
      senderWalletLabel: 'Your Polygon PoS Sender Wallet (optional in DRY_RUN)',
      senderWalletPlaceholder: '0x... (42-character address)',
      senderWalletError: 'Polygon sender wallet must be a valid 42-character address starting with 0x.',
      walletHintOptional: 'Optional in DRY_RUN; recommended for anti-front-running order binding.',
      walletHintRequired: 'Mandatory in LIVE settlement mode.',
      checkoutTitle: 'Order Checkout',
      exactPayableLabel: 'Exact Payable Amount',
      destinationWalletLabel: 'AMIRBTC Destination Wallet',
      usdcContractLabel: 'Native USDC Contract (Polygon)',
      txHashLabel: 'Transaction Hash (TxID)',
      txHashPlaceholder: '0x...',
      submitTxCta: 'Submit TxID',
      txSubmitting: 'Submitting TxID...',
      txSuccessDryRun:
        'Request recorded in DRY_RUN mode. This does not mean the transaction was verified on-chain or the subscription was activated.',
      txSuccessLive: 'Transaction hash queued for Polygon PoS on-chain verification.',
      authRequiredCheckout: 'Open this Mini App inside @EDGE_LicenceBot to create a verified order.',
      noOrderYet: 'Select a plan first to create an order.',
    },
    devices: {
      title: 'Connected Devices',
      subtitle: 'Manage linked EDGE Android installations and control device access.',
      emptyTitle: 'No devices connected yet',
      emptyDescription:
        'Once you connect your EDGE Android app to this Telegram account, your linked devices will appear here.',
      connectCta: 'Connect EDGE App',
      slotsUsedLabel: 'Slots Used',
      activeStatus: 'Active',
      inactiveStatus: 'Inactive',
      lastSeenLabel: 'Last Connection',
      androidLabel: 'Android',
      appVersionLabel: 'App',
      currentDeviceNote: 'Current-device match is verified inside the EDGE Android app only.',
      unlinkCta: 'Unlink Device',
      unlinkConfirmTitle: 'Unlink this device?',
      unlinkConfirmDescription:
        'Access for this EDGE Android installation will be revoked immediately, freeing one slot.',
      unlinkSuccess: 'Device unlinked successfully.',
      pairNotice: 'Automatic Android one-time code pairing will be connected in the dedicated pairing phase.',
    },
    notifications: {
      title: 'Notification Center',
      subtitle: 'Official notices for subscriptions, payments, devices, and support.',
      allTab: 'All',
      subscriptionTab: 'Subscription',
      paymentTab: 'Payments',
      deviceTab: 'Devices',
      supportTab: 'Support',
      systemTab: 'System',
      unreadBadge: 'New',
      markReadLocal: 'Mark read',
      markAllReadLocal: 'Mark all read on this device',
      localReadNotice:
        'Read markers are currently stored locally on this device until backend read-receipt sync is added.',
      emptyTitle: 'No notifications yet',
      emptyDescription: 'Real billing, license, device, and support updates will appear here.',
      openAction: 'Open related view',
    },
    support: {
      title: 'Support',
      subtitle: 'Submit requests and track replies from the EDGE support team.',
      emptyTitle: 'No support requests yet',
      emptyDescription:
        'Need help with app pairing, billing, or licenses? You can open a new support request anytime.',
      newRequestCta: 'Create Support Request',
      myTicketsTitle: 'Your Support Tickets',
      categoryLabel: 'Category',
      categoryNote: 'Selected category is tagged in the ticket subject for the support team.',
      categories: {
        subscription: 'Subscription & License',
        payment: 'Payment & TxID',
        devices: 'Devices & Pairing',
        technical: 'Technical Issue',
        other: 'Other',
      },
      priorityLabel: 'Priority',
      priorities: {
        low: 'Low',
        normal: 'Normal',
        high: 'High',
        urgent: 'Urgent',
      },
      subjectLabel: 'Subject',
      subjectPlaceholder: 'e.g., Payment verification or device slot question',
      messageLabel: 'Description',
      messagePlaceholder: 'Describe your question or issue clearly...',
      relatedOrderLabel: 'Related Order (optional)',
      noOrderOption: 'No order selected',
      attachmentsLabel: 'Attachments',
      attachmentsUnavailable: 'File attachments require backend upload storage support.',
      submitCta: 'Submit Support Ticket',
      submitting: 'Submitting ticket...',
      submitSuccess: 'Support ticket created successfully.',
      statuses: {
        open: 'Open',
        in_progress: 'In Progress',
        resolved: 'Answered',
        closed: 'Closed',
      },
      initialMessageHeading: 'Your Request',
      adminReplyHeading: 'EDGE Support Reply',
      awaitingReplyText: 'Awaiting response from support team.',
      followUpUnavailable: 'Follow-up replies and reopening require dedicated backend endpoints.',
      authRequiredText: 'Open inside @EDGE_LicenceBot to submit or view support tickets.',
    },
    account: {
      title: 'Account & Settings',
      identityTitle: 'Telegram Identity',
      telegramIdLabel: 'Telegram ID',
      usernameLabel: 'Username',
      statusLabel: 'Session Status',
      languageCodeLabel: 'Telegram Language',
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
      settingsButtonLabel: 'Settings',
      settingsTitle: 'Settings & App Info',
      themeTitle: 'Appearance Theme',
      themeSubtitle: 'Switch smoothly between Obsidian Glass Dark, Light, or System preference.',
      themes: {
        dark: 'Dark',
        light: 'Light',
        system: 'System',
      },
      legalTitle: 'Information & Policies',
      termsTitle: 'Terms & Conditions',
      termsBody:
        'All EDGE licenses are cryptographically signed with RSA-2048 and remain valid strictly up to the bound device allowance of the purchased plan.',
      privacyTitle: 'Privacy Policy',
      privacyBody:
        'Your Telegram identity is verified solely via signed Telegram initData. No RSA private keys or unnecessary personal fields are exposed or stored on unauthorized devices.',
      aboutTitle: 'About AMIRBTC',
      aboutBody:
        'EDGE LICENSE CENTER is the official account, subscription, device, and support platform for EDGE by AMIRBTC.',
      contactTitle: 'Official Contact',
      contactBody: 'Official Telegram support and license bot: @EDGE_LicenceBot',
      appVersionLabel: 'App Version',
      appVersionValue: '1.8.3.6 Obsidian',
    },
    orders: {
      title: 'Orders & Payments',
      subtitle: 'Complete Polygon USDC order records and transaction verification status.',
      searchPlaceholder: 'Search by order code or TxID...',
      ordersHeading: 'Orders',
      paymentsHeading: 'Submitted Payments',
      emptyOrders: 'No orders created yet.',
      emptyPayments: 'No payments submitted yet.',
      submitTxAction: 'Submit / View TxID',
      txCountLabel: 'Payments',
    },
    secondaryShells: {
      ordersTitle: 'Orders & Payments',
      ordersDescription:
        'Your order history, payment confirmation progress, and official receipts are shown here.',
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
        'Subscription, payment, and security notices for your account appear here.',
      ownerTitle: 'Owner Console',
      ownerUnauthorizedTitle: 'Restricted to Authorized Owner',
      ownerUnauthorizedDescription:
        'This section requires server-verified owner or administrative privileges.',
      backToPrevious: 'Back to Previous Screen',
    },
    trial: {
      heroLabel: '72-Hour Free Trial',
      heroTitle: 'Activate Your EDGE Free Trial',
      heroSubtitle:
        'Full 72-hour evaluation for one Android device, verified via your Telegram identity and signed with an RSA-2048 receipt.',
      tokenDetected: 'Android handoff token ready',
      channelRequirement: 'Membership check: official channel @AMIR_BTC_2024',
      policyNote:
        'Each Telegram account and Android device is eligible for a single 72-hour Trial.',
      missingStartParamHint:
        'If you opened this screen directly, launch Free Trial from inside the EDGE Android app so your device handoff token is attached.',
      activateCta: 'Activate 72-Hour Free Trial',
      activatingCta: 'Verifying & activating Trial...',
      activatingHint:
        'Verifying @AMIR_BTC_2024 membership and issuing your signed Serverless Trial receipt...',
      successStatus: 'Trial Activated',
      recoveredStatus: 'Active Trial Restored',
      successTitle: 'Your 72-Hour Trial Is Active',
      recoveredNotice:
        'Your existing active Trial for this account and device was restored with its original expiration unchanged.',
      activationIdLabel: 'Activation ID',
      startsAtLabel: 'Started At',
      expiresAtLabel: 'Expires At',
      deviceLabel: 'Device Fingerprint',
      receiptTitle: 'Signed RSA-2048 Trial Receipt',
      receiptHint:
        'Cryptographically bound exclusively to this Android device for EDGE verification.',
      copyReceiptCta: 'Copy Trial Receipt',
      copiedReceiptFeedback: 'Trial receipt copied to clipboard',
      viewPlansCta: 'View PRO Plans',
      contactSupportCta: 'Contact Support',
      retryCta: 'Try Again',
      recheckMembershipCta: 'Re-check Membership',
      alreadyUsedTitle: 'Trial Already Used',
      alreadyUsedDescription:
        'A 72-hour Trial has already been claimed or expired on this Telegram account or Android device. Choose an official PRO plan to continue.',
      handoffInvalidTitle: 'Android Handoff Expired or Invalid',
      handoffInvalidDescription:
        'The one-time Android handoff link has expired (5-minute limit), was already used, or is missing. Return to the EDGE Android app and tap Start Free Trial again.',
      outsideTelegramTitle: 'Open Inside Telegram Mini App',
      outsideTelegramDescription:
        'For cryptographic identity protection, Trial activation only works inside the official @EDGE_LicenceBot Telegram Mini App with Serverless enabled.',
      outsideTelegramAction: 'Open in @EDGE_LicenceBot',
      channelRequiredTitle: 'Channel Membership Required',
      channelRequiredDescription:
        'Join the official @AMIR_BTC_2024 channel first, then verify membership to obtain your single-use Trial attestation.',
      authErrorTitle: 'Telegram Authentication Required',
      authErrorDescription:
        'Your signed Telegram Mini App session could not be verified or has expired. Reopen this Mini App from @EDGE_LicenceBot or the EDGE Android app.',
      serviceUnavailableTitle: 'Service Temporarily Unavailable',
      serviceUnavailableDescription:
        'We could not complete the attestation or Serverless request right now. Check your connection and try again shortly.',
    },
  },
};

export function getShellDictionary(locale: AppLocale): ShellDictionary {
  return shellDictionaries[locale];
}
