// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/** Manga translation: its button, its part of the reading settings, its settings and its notices. */
export const AR_TRANSLATION: Record<string, string> = {
  // ---- in the reader ----
  Translation: 'الترجمة',
  'Translation (T)': 'الترجمة (T)',
  'Translation settings': 'إعدادات الترجمة',
  'Translate this series': 'ترجمة هذه السلسلة',
  Automatic: 'تلقائي',
  Always: 'دائمًا',
  Never: 'أبدًا',
  'Leaves out chapters that are already in your language': 'لا يترجم الفصول المكتوبة بلغتك أصلًا',
  'Language for this series': 'لغة ترجمة هذه السلسلة',
  'Same as other series ({language})': 'مثل بقية السلاسل ({language})',
  '{language} (not in {translator})': '{language} (غير متاحة في {translator})',

  // ---- how it is getting on ----
  "Translation isn't available.": 'الترجمة غير متاحة.',
  'Translation is off.': 'الترجمة متوقفة.',
  'The translation is hidden.': 'الترجمة مخفية.',
  'Translating…': 'جارٍ الترجمة…',
  'The pages near you are ready.': 'الصفحات القريبة منك جاهزة.',
  'This chapter is already in your language.': 'هذا الفصل مكتوب بلغتك أصلًا.',
  'It tries again by itself in a moment.': 'ستُعاد المحاولة تلقائيًا بعد لحظات.',
  'It tries again by itself: {time}.': 'ستُعاد المحاولة تلقائيًا: {time}.',

  // ---- what can go wrong ----
  'This translator needs your own key, or the saved one was not accepted.':
    'يحتاج هذا المترجم إلى مفتاحك الخاص، أو أن المفتاح المحفوظ غير مقبول.',
  "This translator can't translate into the language you chose.":
    'هذا المترجم لا يترجم إلى اللغة التي اخترتها.',
  "The translator can't take more text for now.": 'لا يقبل المترجم نصوصًا أخرى حاليًا.',
  "Couldn't reach the translator.": 'تعذّر الاتصال بالمترجم.',
  "The translator's answer makes no sense.": 'رد المترجم غير مفهوم.',
  'The files that read the pages are missing or damaged. Download them in its settings.':
    'الملفات اللازمة لقراءة الصفحات ناقصة أو تالفة. نزّلها من إعدادات الترجمة.',
  "Yomi can't start what reads the pages. It needs Visual C++ from Microsoft.":
    'لا يستطيع Yomi تشغيل قارئ الصفحات. يحتاج إلى \u2066Visual C++\u2069 من مايكروسوفت.',
  "This page's picture can't be read.": 'تعذّرت قراءة صورة هذه الصفحة.',
  "This page's picture is too large to translate.": 'صورة هذه الصفحة أكبر من أن تُترجم.',
  'Translation stopped working.': 'توقفت الترجمة عن العمل.',

  // ---- Settings → Translation ----
  'Shows manga, manhwa and manhua in your language, inside their own speech bubbles. Pages are read on this PC; only their text is sent to the translator you choose. Press T while reading to hide the translation or show it again.':
    'تعرض المانجا والمانهوا والمانها بلغتك داخل فقاعات الحوار نفسها. تُقرأ الصفحات على هذا الجهاز، ولا يُرسل إلى المترجم الذي تختاره إلا نصها. اضغط T أثناء القراءة لإخفاء الترجمة أو إظهارها.',
  'Translate while I read': 'الترجمة أثناء القراءة',
  'Translate into': 'الترجمة إلى',
  'Choose a language': 'اختر لغة',
  Translator: 'المترجم',
  'MyMemory translates only about 5,000 characters a day for free. That may not be enough for one chapter.':
    'لا يترجم MyMemory مجانًا إلا نحو 5,000 حرف في اليوم، وقد لا يكفي ذلك لفصل واحد.',
  'Translate sound effects too': 'ترجمة المؤثرات الصوتية أيضًا',
  'Translate the next pages before I reach them': 'ترجمة الصفحات التالية قبل أن أصل إليها',
  'Do that on battery power too': 'حتى عند استخدام البطارية',
  'Saved translations: {size}': 'الترجمات المحفوظة: {size}',
  'Clear saved translations': 'مسح الترجمات المحفوظة',
  'Manga translation based on the method of EchoSub Lens by Mohammad Al-Safadi':
    'ترجمة المانجا مبنية على طريقة EchoSub Lens، من تطوير Mohammad Al-Safadi',

  // what reading pages needs
  'To read pages on this PC, Yomi needs some files ({size}). They are downloaded once, then translation can be turned on.':
    'لقراءة الصفحات على هذا الجهاز، يحتاج Yomi إلى بعض الملفات ({size}). تُنزَّل مرة واحدة، ثم يمكنك تشغيل الترجمة.',
  'Download ({size})': 'تنزيل ({size})',
  'Downloading…': 'جارٍ التنزيل…',
  "The download didn't work. Check your internet and free space, then try again.":
    'لم ينجح التنزيل. تحقق من الإنترنت والمساحة الفارغة ثم حاول مجددًا.',
  'To read pages, Yomi needs Microsoft Visual C++, which this PC may not have. It is free, from Microsoft. Install it, then press Check again. If it still does not work, restart Yomi.':
    'لقراءة الصفحات، يحتاج Yomi إلى \u2066Microsoft Visual C++\u2069، وقد لا يكون على هذا الجهاز. وهو مجاني من مايكروسوفت. ثبّته ثم اضغط «تحقق مجددًا». وإذا لم ينجح، فأعد تشغيل Yomi.',
  "Open the settings in Yomi's main window.": 'افتح الإعدادات من نافذة Yomi الرئيسية.',
  'Get it from Microsoft': 'نزّله من مايكروسوفت',
  'Check again': 'تحقق مجددًا',

  Licences: 'الرخص',

  // a translator's key
  'Your {translator} key': 'مفتاحك في {translator}',
  'A new key': 'مفتاح جديد',
  'Save the key': 'حفظ المفتاح',
  'Remove the key': 'إزالة المفتاح',
  'A key is saved.': 'المفتاح محفوظ.',
  'No key is saved. Translation needs one.': 'لا يوجد مفتاح محفوظ. لن تعمل الترجمة بدونه.',
  "Windows can't keep the key safe on this PC, so it was not saved.":
    'لا يستطيع Windows حفظ المفتاح بأمان على هذا الجهاز، لذلك لم يُحفظ.',

  // before text is sent to someone
  'Use {translator}?': 'هل تريد استخدام {translator}؟',
  'Yomi reads the text in the pages on this PC. The pictures stay on this PC: only the text is sent to {company}, to be translated. That includes pages Yomi gets ready before you reach them.':
    'يقرأ Yomi نص الصفحات على هذا الجهاز. تبقى الصور على جهازك، ولا يُرسل إلى {company} إلا النص لترجمته. ويشمل ذلك الصفحات التي يجهّزها Yomi قبل أن تصل إليها.',
  "{translator} can't translate into {language}. Choose another language, or cancel to keep your settings as they are.":
    'لا يترجم {translator} إلى: {language}. اختر لغة أخرى، أو ألغِ لتبقى إعداداتك كما هي.',
  Agree: 'موافق',
  'Agree and turn on': 'موافق، شغّل الترجمة'
}
