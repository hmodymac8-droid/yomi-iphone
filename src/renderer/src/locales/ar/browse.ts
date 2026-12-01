/** Discover, Added by me, New, the genre loading panel, and the Similar and MyAnimeList rows. */
export const AR_BROWSE: Record<string, string> = {
  // Discover: page head and sites
  'Your combined catalog': 'فهرسك الموحّد',
  Discover: 'استكشاف',
  'One quiet place for every series you follow.': 'مكان هادئ واحد لكل السلاسل التي تتابعها.',
  title: 'عنوان',
  titles: 'عنوان',
  '{n} titles': '{n} عنوان',
  '1 site': 'موقع واحد',
  '{n} sites': '{n} موقع',
  'Add a site': 'إضافة موقع',
  "paste any manga site's address and it joins your catalog.":
    'الصق رابط أي موقع مانجا لينضم إلى فهرسك.',
  'Detecting…': 'جارٍ التعرّف…',
  '+ Add': '+ إضافة',
  'Starting…': 'جارٍ البدء…',
  'Popular sites': 'مواقع مشهورة',
  '{n} sites tested with Yomi — click one to add it to your catalog.':
    '{n} موقع مُجرَّب مع Yomi — انقر على أحدها لإضافته إلى فهرسك.',
  'Hide the site list': 'إخفاء قائمة المواقع',
  'Show the site list': 'إظهار قائمة المواقع',
  'scanning…': 'جارٍ الفحص…',
  'scanning page {n}…': 'جارٍ فحص الصفحة {n}…',
  stop: 'إيقاف',
  'Fetch new titles': 'جلب العناوين الجديدة',
  refresh: 'تحديث',
  'Delete site': 'حذف الموقع',
  "Paste a manga site URL above (for example the site's home page) and I'll list every series on it.":
    'الصق رابط موقع مانجا في الأعلى (مثل صفحته الرئيسية) وسأعرض كل السلاسل الموجودة فيه.',

  // Discover: checking the series you follow
  'Following {n} series': 'تتابع {n} سلسلة',
  'checking for new chapters…': 'جارٍ البحث عن فصول جديدة…',
  'checked {ago}': 'آخر فحص {ago}',
  'not checked yet': 'لم يُفحص بعد',
  'check now': 'افحص الآن',
  'Download new chapters of the series you follow as soon as they appear':
    'نزّل الفصول الجديدة للسلاسل التي تتابعها فور صدورها',
  'auto-download new chapters': 'تنزيل الفصول الجديدة تلقائيًا',

  // Discover: rows above the catalog
  'Continue reading': 'أكمل القراءة',
  'Remove from Continue reading': 'إزالة من «أكمل القراءة»',
  'New chapters': 'فصول جديدة',
  Dismiss: 'تجاهل',
  'Continue · {chapter}': 'أكمل · {chapter}',
  'Following · {n} new': 'المتابَعة · {n} جديد',
  Following: 'المتابَعة',
  'Open {title}': 'فتح {title}',
  'Read now': 'اقرأ الآن',
  Details: 'التفاصيل',

  // Discover: All titles (search, filters, sort)
  '{n} titles · page {p} of {pages}': '{n} عنوان · الصفحة {p} من {pages}',
  'Results for “{q}”': 'نتائج البحث عن «{q}»',
  'All titles': 'كل العناوين',
  'Search Arabic sites': 'ابحث في المواقع العربية',
  'Search English sites': 'ابحث في المواقع الإنجليزية',
  'Search these titles': 'ابحث في هذه العناوين',
  'Search in these titles': 'البحث في هذه العناوين',
  'Clear the search': 'مسح البحث',
  'Language of the sites': 'لغة المواقع',
  'All sites': 'كل المواقع',
  All: 'الكل',
  'Every title': 'كل العناوين',
  'Titles whose page says they are {kind} (more appear as series are opened)':
    'عناوين تذكر صفحتها أنها {kind} (يظهر المزيد كلما فُتحت السلاسل)',
  'Choose which sites to search': 'اختر المواقع التي تبحث فيها',
  'All sites ({n})': 'كل المواقع ({n})',
  '{n} of {total} sites': '{n} من {total} موقع',
  all: 'الكل',
  'tick the sites to search': 'حدّد المواقع التي تبحث فيها',
  'Search only this site': 'ابحث في هذا الموقع فقط',
  only: 'فقط',
  'Genres come from the series pages the app has read so far':
    'التصنيفات مأخوذة من صفحات السلاسل التي قرأها التطبيق حتى الآن',
  'All genres': 'كل التصنيفات',
  'No genres yet ({n}): open them to load': 'بلا تصنيفات بعد ({n}): افتحها لتحميلها',
  'Site order': 'ترتيب الموقع',
  Mixed: 'مختلط',
  'On most sites': 'في أكثر المواقع',
  'By genre': 'حسب التصنيف',
  'Most chapters': 'الأكثر فصولًا',
  'Sort by': 'الترتيب حسب',
  'Then by': 'وبعدها حسب',
  'then by…': 'وبعدها…',
  'Nothing else': 'بدون ترتيب ثاني',
  '≈ {n} ch.': '≈ {n} فصل',
  '{n} ch.': '{n} فصل',
  'Numbers with ≈ are the newest chapter on the sites’ lists. Titles whose number isn’t known yet come last; opening one counts its chapters.':
    'الأرقام اللي معها ≈ هي رقم آخر فصل في قوائم المواقع. والعناوين اللي ما نعرف عدد فصولها تجي في الآخر، وإذا فتحت واحد منها ينحسب عدد فصوله.',
  'A – Z': 'أ – ي',
  'Z – A': 'ي – أ',
  "These titles' genres aren't known yet. Open one and its genres load straight away; the background scan fills in the rest site by site.":
    'تصنيفات هذه العناوين غير معروفة بعد. افتح أحدها لتُحمَّل تصنيفاته فورًا، ويُكمل الفحص في الخلفية الباقي موقعًا تلو الآخر.',

  // Discover: pages
  'First page': 'الصفحة الأولى',
  '‹ Prev': '‹ السابق',
  'Next ›': 'التالي ›',
  'Last page': 'الصفحة الأخيرة',
  'go to': 'انتقل إلى',
  'of {n}': 'من {n}',
  'Keep scrolling past the bottom of a page to open the next one':
    'تابع التمرير بعد نهاية الصفحة لفتح الصفحة التالية',
  'scroll down for next page': 'مرّر للأسفل للصفحة التالية',
  'Next page ›': 'الصفحة التالية ›',
  'or keep scrolling down': 'أو واصل التمرير لأسفل',

  // Added by me
  'Added by me': 'أضفتُها',
  'Single titles you saved by pasting their page address.': 'عناوين مفردة حفظتها بلصق رابط صفحتها.',
  'Save a single title': 'احفظ عنوانًا واحدًا',
  "Paste the address of a title's page from any site. It is saved here and opens like any other series.":
    'الصق رابط صفحة عنوان من أي موقع. سيُحفظ هنا ويُفتح مثل أي سلسلة أخرى.',
  'https://… the address of one title': 'https://… رابط عنوان واحد',
  'Reading…': 'جارٍ القراءة…',
  'Add title': 'إضافة العنوان',
  'Add it and queue every chapter for download': 'أضِفه وضع كل فصوله في قائمة التنزيل',
  'Add + download all': 'إضافة + تنزيل الكل',
  'Reading the chapter list…': 'جارٍ قراءة قائمة الفصول…',
  'Queued {n} chapters of "{title}". Watch them in Downloads.':
    'أُضيف {n} فصل من «{title}» إلى قائمة التنزيل. تابِعها في التنزيلات.',
  'Updated "{title}" ({n} chapters).': 'حُدِّث «{title}» (الفصول: {n}).',
  'Added "{title}" ({n} chapters).': 'أُضيف «{title}» (الفصول: {n}).',
  'Nothing here yet. Paste the address of one title above and it is saved here.':
    'لا شيء هنا بعد. الصق رابط عنوان واحد في الأعلى ليُحفظ هنا.',
  'Remove from Added by me': 'إزالة من «أضفتُها»',
  'Remove "{title}" from "Added by me"?\n\nDownloaded chapters are kept (delete them in Downloads).':
    'إزالة «{title}» من «أضفتُها»؟\n\nستبقى الفصول المُنزَّلة (احذفها من التنزيلات).',

  // Loading genres (Discover and Sites)
  'working out the time…': 'جارٍ حساب الوقت…',
  'less than a minute left': 'بقيت أقل من دقيقة',
  'about {n} min left': 'بقي نحو {n} د',
  'about {h} h {m} min left': 'بقي نحو {h} س {m} د',
  'about {h} h left': 'بقي نحو {h} س',
  'Loading genres': 'جارٍ تحميل التصنيفات',
  '{done} of {total} sites done': 'اكتمل {done} من {total} موقع',
  '{n} titles have genres so far': 'عناوين لها تصنيفات حتى الآن: {n}',
  'starting…': 'جارٍ البدء…',
  'This is a one-time setup.': 'هذا إعداد يتم مرة واحدة.',
  "Yomi is reading every site's genres once so you can sort and filter all your titles by genre. You can keep reading while it runs, and it picks up where it stopped if you close the app. Once it finishes, this panel goes away and Yomi only refreshes each site's genres about once a week in the background.":
    'يقرأ Yomi تصنيفات كل موقع مرة واحدة لتتمكن من ترتيب كل عناوينك وتصفيتها حسب التصنيف. يمكنك متابعة القراءة أثناء ذلك، ويُكمل من حيث توقف إن أغلقت التطبيق. وعند الانتهاء تختفي هذه اللوحة، ولا يُحدّث Yomi تصنيفات كل موقع إلا مرة في الأسبوع تقريبًا في الخلفية.',
  "Yomi reads each site's genre pages (or each title's page) in the background, every site at its own gentle pace so none of them gets more than an ordinary reader's traffic. It keeps going after a restart. Opening a title loads its genres straight away.":
    'يقرأ Yomi صفحات التصنيفات في كل موقع (أو صفحة كل عنوان) في الخلفية، كل موقع بوتيرة هادئة خاصة به حتى لا يتلقى أي منها أكثر من زيارات قارئ عادي. ويستمر بعد إعادة التشغيل. وفتح أي عنوان يحمّل تصنيفاته فورًا.',
  Done: 'تم',
  'Not read (genres load when you open a title)': 'لم يُقرأ (تُحمَّل التصنيفات عند فتح عنوان)',
  Paused: 'متوقف مؤقتًا',
  'Waiting to start': 'بانتظار البدء',
  '{done} of {total}': '{done} من {total}',
  // what the app says it is doing (sent by the genre reader)
  'Reading the site’s title list with genres': 'قراءة قائمة عناوين الموقع مع تصنيفاتها',
  'Reading genre pages': 'قراءة صفحات التصنيفات',
  'Reading titles one by one': 'قراءة العناوين واحدًا تلو الآخر',

  // Similar and Because you read
  'Similar on your sites': 'مشابه في مواقعك',
  'Because you read': 'لأنك قرأت',

  // MyAnimeList
  'Ranked #{n}': 'المرتبة #{n}',
  '{n} readers': '{n} قارئ',
  'Score {score} from {n} people': 'التقييم {score} (قيّمه {n} شخص)',
  'Score {score}': 'التقييم {score}',
  'Ranked #{n} on MyAnimeList': 'المرتبة #{n} على MyAnimeList',
  '#{n} most popular': 'الترتيب #{n} في الشعبية',
  'Click to open it on MyAnimeList': 'انقر لفتحه على MyAnimeList',
  'Top on MyAnimeList': 'الأفضل على MyAnimeList',
  'Most popular': 'الأكثر شعبية',
  'None of these are on your sites yet.': 'لا يوجد أي منها في مواقعك بعد.',

  // New
  New: 'الجديد',
  'New chapters of the series you follow': 'فصول جديدة من السلاسل التي تتابعها',
  '{n} not read yet': 'غير مقروءة: {n}',
  'Not read only': 'غير المقروءة فقط',
  'Checking…': 'جارٍ الفحص…',
  'Check now': 'افحص الآن',
  "You aren't following anything yet. Follow a series (or just read it) and its new chapters show up here.":
    'لا تتابع أي شيء بعد. تابِع سلسلة (أو اقرأها فقط) وستظهر فصولها الجديدة هنا.',
  "You've read every new chapter.": 'قرأتَ كل الفصول الجديدة.',
  'No new chapters yet. Yomi checks the series you follow every so often, or press Check now.':
    'لا فصول جديدة بعد. يفحص Yomi السلاسل التي تتابعها من حين لآخر، أو اضغط «افحص الآن».',
  "Couldn't open {title} right now. Open it from its page instead.":
    'تعذّر فتح {title} الآن. افتحها من صفحتها بدلًا من ذلك.',
  'Open the series': 'فتح السلسلة',
  read: 'مقروء',
  'Opening…': 'جارٍ الفتح…',
  Read: 'اقرأ',
  'Read again': 'اقرأ مجددًا',
  Today: 'اليوم',
  Yesterday: 'أمس',
  'This week': 'هذا الأسبوع',
  Earlier: 'قبل ذلك'
}
