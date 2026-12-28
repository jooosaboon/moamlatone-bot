const fs = require('fs');
const path = require('path');
const Parser = require('rss-parser');
const puppeteer = require('puppeteer');

// كل الروابط والمصادر والبيانات تُقرأ من GitHub Secrets المشفرة
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const STUDIO_USER = (process.env.STUDIO_USER || '').trim();
const STUDIO_PASS = (process.env.STUDIO_PASS || '').trim();
const TELEGRAM_BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const TELEGRAM_CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();

const STUDIO_LOGIN_URL = (process.env.STUDIO_LOGIN_URL || '').trim();
const STUDIO_NEW_URL = (process.env.STUDIO_NEW_URL || '').trim();
const RSS_FEEDS = JSON.parse(process.env.RSS_FEEDS_JSON || '[]');

// أقصى عدد أخبار في الدورة الواحدة (مناسبة للتشغيل كل ربع ساعة)
const MAX_ARTICLES_PER_RUN = 10;
const MAX_PER_SOURCE = 2; // حد أقصى خبرين من كل مصدر في الدورة لضمان التنوع

const SITE_CATEGORIES = [
  'اقتصاد',
  'بنوك',
  'محافظ ومدفوعات',
  'أسواق',
  'شركات',
  'دليلك المالي'
];

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const BLOCKED_KEYWORDS = [
  'الأهلي', 'الزمالك', 'بيراميدز', 'الإسماعيلي', 'المصري البورسعيدي',
  'الدوري المصري', 'الدوري الإنجليزي', 'الدوري الإسباني', 'دوري أبطال',
  'منتخب مصر', 'فيفا', 'كاف', 'يويفا', 'اتحاد الكرة', 'كرة القدم',
  'لاعب', 'صفقة انتقال', 'انتقالات', 'ميركاتو', 'مدرب', 'مدير فني',
  'جهاز فني', 'تعاقد مع لاعب', 'رحيل لاعب', 'إصابة لاعب', 'كأس العالم',
  'الأولمبياد', 'ليفربول', 'ريال مدريد', 'برشلونة', 'مانشستر سيتي',
  'محمد صلاح', 'زيزو', 'إمام عاشور', 'بن شرقي', 'كولر', 'جوميز',
  'مباراة', 'تشكيل الفريق', 'أهداف المباراة', 'نادي الأهلي', 'نادي الزمالك',
  'القيمة التسويقية للاعب', 'فسخ عقد', 'إعارة لاعب', 'تجديد عقد لاعب',
  'بقع الحبر', 'إزالة البقع', 'غسيل الملابس', 'تنظيف المنزل', 'وصفة طبيعية',
  'طريقة عمل', 'مكونات الوصفة', 'الدايت', 'إنقاص الوزن', 'العناية بالبشرة',
  'مكياج', 'أبراج اليوم', 'توقعات الأبراج', 'مسلسل', 'فيلم جديد', 'مطرب',
  'مهرجان سينمائي', 'حفل زفاف', 'طلاق الفنانة', 'جريمة قتل', 'مباحث الجيزة',
  'النيابة العامة تحبس', 'حادث تصادم', 'فستان', 'إطلالة', 'صحة المرأة',
  'طقس اليوم', 'درجات الحرارة', 'امتحانات الثانوية'
];

const REQUIRED_ECON_KEYWORDS = [
  'بنك', 'البنك', 'بنوك', 'المركزي', 'اقتصاد', 'مالية', 'المالية', 'استثمار',
  'بورصة', 'البورصة', 'أسهم', 'سهم', 'سندات', 'شهادات', 'شهادة ادخار', 'وديعة',
  'فائدة', 'الفائدة', 'تضخم', 'التضخم', 'دولار', 'الدولار', 'عملة', 'عملات',
  'صرف', 'جنيه', 'ذهب', 'الذهب', 'أسعار', 'سعر', 'قرض', 'قروض', 'تمويل',
  'ضرائب', 'ضريبة', 'جمارك', 'صادرات', 'واردات', 'تجارة', 'شركة', 'شركات',
  'أرباح', 'إيرادات', 'ميزانية', 'موازنة', 'استحواذ', 'اندماج', 'طرح',
  'إنستاباي', 'انستاباي', 'instapay', 'محفظة', 'محافظ', 'فودافون كاش',
  'أورنج كاش', 'اتصالات كاش', 'وي باي', 'فوري', 'ميزة', 'مدفوعات', 'دفع إلكتروني',
  'تحويل لحظي', 'تحويلات', 'فيزا', 'ماستركارد', 'بطاقة', 'بطاقات', 'ائتمان',
  'atm', 'ماكينة صراف', 'نقاط البيع', 'pos', 'الشمول المالي', 'تطبيق بنكي',
  'تمويل عقاري', 'عقارات', 'تطوير عقاري', 'بترول', 'غاز', 'طاقة', 'صناعة',
  'مصنع', 'تصدير', 'استيراد', 'دعم', 'تموين', 'أسواق', 'سوق', 'تداول',
  'رأس المال', 'نمو', 'مؤشر', 'ديون', 'سداد', 'فائدة بنكية', 'حساب بنكي',
  'اقتصادي', 'المستثمرين', 'مستثمر', 'أصول', 'سيولة', 'نقدي', 'نقدية',
  'زراعة', 'محاصيل', 'قمح', 'سكر', 'قطن', 'توريد', 'إنتاج', 'مشروعات', 'موانئ',
  'فنتك', 'تكنولوجيا مالية', 'رسوم التحويل', 'حدود السحب', 'حد السحب', 'شروط', 'خطوات'
];

function isBlockedNews(title = '', content = '') {
  const fullText = `${title} ${content}`.toLowerCase();
  return BLOCKED_KEYWORDS.some(word => fullText.includes(word.toLowerCase()));
}

function hasEconomicKeyword(title = '', content = '') {
  const fullText = `${title} ${content}`.toLowerCase();
  return REQUIRED_ECON_KEYWORDS.some(word => fullText.includes(word.toLowerCase()));
}

// دالة التوجيه الذكي لضمان توزيع الأخبار على الأقسام الفارغة
function getCategoryHint(title = '', content = '') {
  const text = `${title} ${content}`.toLowerCase();

  const walletsKeywords = [
    'إنستاباي', 'انستاباي', 'instapay', 'محفظة', 'محافظ', 'فودافون كاش',
    'أورنج كاش', 'اتصالات كاش', 'وي باي', 'فوري', 'مدفوعات', 'دفع إلكتروني',
    'تحويلات', 'تحويل لحظي', 'فيزا', 'ماستركارد', 'ميزة', 'بطاقة', 'بطاقات',
    'فنتك', 'تكنولوجيا مالية', 'باي بال', 'ابل باي', 'apple pay', 'pos', 'نقاط البيع',
    'ماكينة صراف', 'atm', 'الشمول المالي', 'تطبيق بنكي', 'رمز استجابة', 'qr'
  ];

  const guideKeywords = [
    'خطوات', 'طريقة', 'كيفية', 'شروط', 'إزاي', 'ازاي', 'نصائح', 'دليل',
    'احسب', 'كيف تفتح', 'كيف تحصل', 'أفضل شهادات', 'مقارنة بين', 'حد السحب',
    'حدود السحب', 'رسوم التحويل', 'موعد صرف', 'الأوراق المطلوبة', 'مستندات',
    'تقديم طلب', 'تفعيل', 'استخراج', 'إلغاء', 'تجنب', 'احذر', 'الفرق بين', 'ما هي شروط'
  ];

  if (walletsKeywords.some(k => text.includes(k))) {
    return 'محافظ ومدفوعات';
  }
  if (guideKeywords.some(k => text.includes(k))) {
    return 'دليلك المالي';
  }
  return null;
}

const parser = new Parser({
  timeout: 15000,
  customFields: {
    item: [
      ['media:content', 'mediaContent', { keepArray: true }],
      ['media:thumbnail', 'mediaThumbnail'],
      ['enclosure', 'enclosure']
    ]
  },
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept': 'application/rss+xml, application/xml, text/xml, */*'
  }
});

function extractImageFromRss(item) {
  if (item.enclosure && item.enclosure.url && item.enclosure.url.match(/\.(jpg|jpeg|png|webp)/i)) {
    return item.enclosure.url;
  }
  if (item.mediaContent && item.mediaContent[0] && item.mediaContent[0].$ && item.mediaContent[0].$.url) {
    return item.mediaContent[0].$.url;
  }
  if (item.mediaThumbnail && item.mediaThumbnail.$ && item.mediaThumbnail.$.url) {
    return item.mediaThumbnail.$.url;
  }
  const html = item['content:encoded'] || item.content || '';
  const imgMatch = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  if (imgMatch && imgMatch[1] && !imgMatch[1].includes('pixel') && !imgMatch[1].includes('logo')) {
    return imgMatch[1];
  }
  return null;
}

async function scrapeArticleDetails(articleUrl, fallbackText, rssImageUrl) {
  try {
    const res = await fetch(articleUrl, {
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
      }
    });
    if (!res.ok) return { text: fallbackText, imageUrl: rssImageUrl, finalUrl: articleUrl };

    const finalUrl = res.url || articleUrl;
    const html = await res.text();

    let imageUrl = rssImageUrl;
    if (!imageUrl) {
      const ogMatch =
        html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ||
        html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
      if (ogMatch && ogMatch[1] && ogMatch[1].startsWith('http') && !ogMatch[1].includes('logo')) {
        imageUrl = ogMatch[1];
      }
    }

    const paragraphs = [];
    const pMatches = html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi);
    for (const match of pMatches) {
      const cleanText = match[1]
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim();

      if (
        cleanText.length > 45 &&
        !cleanText.includes('جميع الحقوق محفوظة') &&
        !cleanText.includes('اقرأ أيضاً') &&
        !cleanText.includes('تابعوا آخر أخبار') &&
        !cleanText.includes('اشترك في')
      ) {
        paragraphs.push(cleanText);
      }
    }

    const fullText = paragraphs.slice(0, 14).join('\n\n');
    return {
      text: fullText.length > fallbackText.length ? fullText : fallbackText,
      imageUrl,
      finalUrl
    };
  } catch (err) {
    return { text: fallbackText, imageUrl: rssImageUrl, finalUrl: articleUrl };
  }
}

async function downloadImageFast(url, dest) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(10000),
    headers: { 'User-Agent': 'Mozilla/5.0' }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 2000) throw new Error('صورة صغيرة جداً');
  fs.writeFileSync(dest, buffer);
  return dest;
}

async function sendTelegramAlertSilently(title, category) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  try {
    const message = `✅ تم نشر خبر جديد\n\n📰 العنوان: ${title}\n📂 القسم: ${category}`;
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      signal: AbortSignal.timeout(4000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text: message })
    });
  } catch (err) {}
}

function safeParseGeminiJson(rawText) {
  let cleaned = rawText.replace(/```json|```/gi, '').trim();
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    const extractField = (fieldName) => {
      const regex = new RegExp(`"${fieldName}"\\s*:\\s*"([\\s\\S]*?)"\\s*(?:,|\\})`);
      const match = cleaned.match(regex);
      return match ? match[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').trim() : '';
    };
    const title = extractField('title');
    const summary = extractField('summary');
    const body = extractField('body');
    const category = extractField('category');
    if (title && body) {
      return { skip: false, title, summary: summary || title, body, category: category || 'اقتصاد' };
    }
    throw e;
  }
}

async function rewriteNewsWithGemini(title, fullContent) {
  const hint = getCategoryHint(title, fullContent);
  const hintInstruction = hint
    ? `\n**تنبيه تصنيف مباشر:** هذا الخبر يحتوي على مؤشرات قوية لقسم "${hint}"، أعطه الأولوية القصوى في التصنيف ما لم يكن هناك تعارض صريح.`
    : '';

  const prompt = `أنت رئيس تحرير اقتصادي وخبير سيو (SEO) لموقع إخباري متخصص حصرياً في الاقتصاد والبنوك والأموال والصناعة والمدفوعات.

تنبيه صارم جداً قبل البدء:
- إذا لم يكن الخبر متعلقاً بشكل مباشر بالاقتصاد، البنوك، الأموال، البورصة، الشركات، الصناعة، الزراعة الاقتصادية (تصدير/أسعار/إنتاج/محاصيل)، الاستثمار، العقارات، الأسعار، التمويل، الذهب، العملات، أو المدفوعات الرقمية، أرجع فوراً:
{"skip": true, "title": "SKIP", "summary": "SKIP", "body": "SKIP", "category": "اقتصاد"}

وإذا كان الخبر اقتصادياً أو مالياً حقيقياً ومناسباً للمنصة، أعد صياغته ليصبح مقالاً صحفياً حصرياً عالي الجودة ومتوافقاً مع معايير Google SEO:
1. skip: اجعلها false.
2. العنوان (title): عنوان صحفي قوي وجذاب (45–65 حرفاً)، يبدأ بالكلمة المفتاحية الأهم، بدون علامات تنصيص مزدوجة داخل النص.
3. الملخص (summary): وصف تعريفي في سطرين (130–160 حرفاً) يلخص جوهر الخبر.
4. نص المقال (body): مقال تحليلي من 350 إلى 480 كلمة مقسم إلى 4 أو 5 فقرات مترابطة بأسلوب الهرم المقلوب، يوضح الأرقام والسياق الاقتصادي وتأثيره، دون مقدمات مكررة.
5. التصنيف (category): اختر قسماً واحداً فقط من: ["بنوك", "محافظ ومدفوعات", "شركات", "أسواق", "دليلك المالي", "اقتصاد"].
   تجنب اختيار "اقتصاد" كخيار افتراضي سهل. وزّع الأخبار بدقة حسب القواعد التالية:
   - "محافظ ومدفوعات": أي خبر عن إنستاباي، المحافظ الإلكترونية، البطاقات (فيزا/ماستركارد/ميزة)، فوري، التحويلات الرقمية، التكنولوجيا المالية (فنتك)، أو ماكينات الصراف الآلي (ATM).
   - "دليلك المالي": أي خبر يشرح خطوات، شروط، أوراق مطلوبة، حدود سحب وتحويل، رسوم، مقارنة شهادات ادخار أو حسابات بنكية، أو نصائح عملية للقارئ لإدارة أمواله.
   - "بنوك": قرارات البنك المركزي، أسعار الفائدة، القروض، الودائع، ونتائج أعمال البنوك.
   - "أسواق": أسعار الذهب، الدولار، العملات، البورصة، الأسهم، السلع، والبترول.
   - "شركات": أرباح الشركات، صفقات الاستحواذ، الاستثمارات، المصانع، والمشروعات العقارية أو الصناعية.
   - "اقتصاد": فقط للسياسات الاقتصادية الكلية (التضخم، الموازنة، الضرائب، الصادرات/الواردات، الديون الحكومية) التي لا تناسب الأقسام الخمسة الأخرى.${hintInstruction}

العنوان الأصلي: ${title}
النص الكامل للمصدر:
${fullContent}`;

  const models = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
  let lastError = '';

  for (const modelName of models) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
      const response = await fetch(endpoint, {
        method: 'POST',
        signal: AbortSignal.timeout(20000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: {
                skip: { type: 'BOOLEAN' },
                title: { type: 'STRING' },
                summary: { type: 'STRING' },
                body: { type: 'STRING' },
                category: { type: 'STRING', enum: SITE_CATEGORIES }
              },
              required: ['skip', 'title', 'summary', 'body', 'category']
            },
            temperature: 0.35
          }
        })
      });

      const data = await response.json();
      if (response.ok && data.candidates && data.candidates[0]?.content?.parts?.[0]?.text) {
        const parsed = safeParseGeminiJson(data.candidates[0].content.parts[0].text);
        if (!SITE_CATEGORIES.includes(parsed.category)) {
          parsed.category = hint || 'اقتصاد';
        }
        return parsed;
      }
      lastError = `${modelName}: ${response.status} ${response.statusText}`;
    } catch (err) {
      lastError = `${modelName}: ${err.message}`;
    }
  }

  throw new Error(`فشل Gemini (${lastError})`);
}

async function fillFast(page, selectors, value) {
  for (const sel of selectors) {
    const el = await page.$(sel);
    if (el) {
      await el.evaluate((node, val) => {
        node.focus();
        if (node.isContentEditable) {
          node.innerText = val;
        } else {
          const proto = node.tagName === 'TEXTAREA'
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(node, val);
          else node.value = val;
        }
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
        node.dispatchEvent(new Event('blur', { bubbles: true }));
      }, value);
      return sel;
    }
  }
  return null;
}

async function run() {
  if (!STUDIO_LOGIN_URL || !STUDIO_NEW_URL || RSS_FEEDS.length === 0) {
    throw new Error('بيانات الإعدادات غير مكتملة في Secrets.');
  }

  let published = JSON.parse(fs.readFileSync('published.json', 'utf8'));
  const articlesBySource = new Map();
  const shuffledFeeds = shuffleArray(RSS_FEEDS);
  let blockedCount = 0;

  console.log(`=== بدء دورة الفحص (${shuffledFeeds.length} مصادر) ===`);

  for (const feedObj of shuffledFeeds) {
    try {
      const feed = await parser.parseURL(feedObj.url);
      const latestItems = feed.items.slice(0, 10);
      const validFromSource = [];

      for (const item of latestItems) {
        if (validFromSource.length >= MAX_PER_SOURCE) break;
        if (published.includes(item.link)) continue;

        const snippet = item.contentSnippet || item.content || item.title;

        if (isBlockedNews(item.title, snippet)) {
          blockedCount++;
          published.push(item.link);
          continue;
        }

        if (!hasEconomicKeyword(item.title, snippet)) {
          published.push(item.link);
          continue;
        }

        const rssImg = extractImageFromRss(item);
        const details = await scrapeArticleDetails(item.link, snippet, rssImg);

        if (isBlockedNews(item.title, details.text)) {
          blockedCount++;
          published.push(item.link);
          continue;
        }

        if (!details.imageUrl) {
          published.push(item.link);
          continue;
        }

        validFromSource.push({
          link: item.link,
          finalUrl: details.finalUrl,
          title: item.title,
          content: details.text,
          sourceName: feedObj.sourceName,
          imageUrl: details.imageUrl
        });
      }

      if (validFromSource.length > 0) {
        articlesBySource.set(feedObj.sourceName, validFromSource);
      }
    } catch (err) {
      console.log(`⚠️ تم تخطي مصدر واحد (${err.code || 'timeout'}).`);
    }
  }

  // التوزيع التبادلي (Round-Robin): خبر واحد من كل مصدر، ثم لفة ثانية
  const selectedQueue = [];
  for (let round = 0; round < MAX_PER_SOURCE; round++) {
    for (const [, list] of articlesBySource.entries()) {
      if (selectedQueue.length >= MAX_ARTICLES_PER_RUN) break;
      if (list[round]) selectedQueue.push(list[round]);
    }
  }

  const articlesQueue = [];
  for (let i = 0; i < selectedQueue.length; i++) {
    const art = selectedQueue[i];
    const tempImg = path.join(__dirname, `temp_cover_${i}.jpg`);
    try {
      await downloadImageFast(art.imageUrl, tempImg);
      articlesQueue.push({ ...art, imagePath: tempImg });
    } catch (imgErr) {
      if (fs.existsSync(tempImg)) fs.unlinkSync(tempImg);
    }
  }

  fs.writeFileSync('published.json', JSON.stringify(published.slice(-1000), null, 2));
  console.log(`📊 الملخص: ${articlesQueue.length} خبر جاهز | ${blockedCount} خبر محظور | مصادر نشطة: ${articlesBySource.size}`);

  if (articlesQueue.length === 0) {
    console.log('⚡ لا توجد أخبار جديدة في هذه الدورة.');
    return;
  }

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  let publishedCount = 0;
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(20000);
    await page.setViewport({ width: 1440, height: 950 });

    await page.goto(STUDIO_LOGIN_URL, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 2000));

    const passInput = await page.$('input[type="password"]');
    if (passInput) {
      await fillFast(page, ['input[type="email"]', 'input[type="text"]'], STUDIO_USER);
      await fillFast(page, ['input[type="password"]'], STUDIO_PASS);
      const clicked = await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('button, input[type="submit"]')).find(b => {
          const t = (b.innerText || b.value || '').trim();
          return t.includes('دخول') || t.includes('تسجيل') || t.toLowerCase().includes('login');
        }) || document.querySelector('button');
        if (btn) { btn.click(); return true; }
        return false;
      });
      if (!clicked) await page.keyboard.press('Enter');
      await new Promise(r => setTimeout(r, 4000));
    }

    for (let idx = 0; idx < articlesQueue.length; idx++) {
      const article = articlesQueue[idx];
      try {
        const rewritten = await rewriteNewsWithGemini(article.title, article.content);

        if (rewritten.skip || rewritten.title === 'SKIP') {
          published.push(article.link);
          fs.writeFileSync('published.json', JSON.stringify(published.slice(-1000), null, 2));
          continue;
        }

        await page.goto(STUDIO_NEW_URL, { waitUntil: 'networkidle2' });
        await page.waitForSelector('input[type="file"]', { timeout: 15000 });
        const fileInput = await page.$('input[type="file"]');
        await fileInput.uploadFile(article.imagePath);
        await new Promise(r => setTimeout(r, 2500));

        await page.evaluate((catName) => {
          const selectEl = document.querySelector('select');
          if (!selectEl) return;
          const option = Array.from(selectEl.options).find(o => o.text.trim() === catName || o.text.includes(catName));
          if (option) {
            selectEl.value = option.value;
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }, rewritten.category);

        await fillFast(page, [
          'input[placeholder*="عنوان الخبر"]',
          'textarea[placeholder*="عنوان الخبر"]',
          '[data-placeholder*="عنوان الخبر"]'
        ], rewritten.title);

        await fillFast(page, [
          'input[placeholder*="ملخص"]',
          'textarea[placeholder*="ملخص"]',
          '[data-placeholder*="ملخص"]'
        ], rewritten.summary || rewritten.title);

        await fillFast(page, [
          '[contenteditable="true"]',
          'textarea[placeholder*="اكتب نص الخبر"]',
          '.ProseMirror',
          '.ql-editor'
        ], rewritten.body);

        await fillFast(page, ['input[placeholder*="البنك المركزي"]'], article.sourceName);
        await fillFast(page, ['input[placeholder*="https://"]'], article.finalUrl);

        await new Promise(r => setTimeout(r, 1000));

        const publishClicked = await page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll('button'));
          const publishBtn = buttons.find(b => (b.innerText || '').trim() === 'نشر');
          if (publishBtn) { publishBtn.click(); return true; }
          return false;
        });

        if (!publishClicked) throw new Error('زر النشر غير موجود');

        await new Promise(r => setTimeout(r, 4000));

        published.push(article.link);
        fs.writeFileSync('published.json', JSON.stringify(published.slice(-1000), null, 2));

        publishedCount++;
        console.log(`✅ [${publishedCount}] تم نشر مقال في قسم (${rewritten.category}).`);
        await sendTelegramAlertSilently(rewritten.title, rewritten.category);
      } catch (artErr) {
        console.error(`❌ تعذر نشر مقال رقم ${idx + 1}: ${artErr.message}`);
      }
    }
  } finally {
    for (const article of articlesQueue) {
      if (fs.existsSync(article.imagePath)) fs.unlinkSync(article.imagePath);
    }
    await browser.close().catch(() => {});
    console.log(`🏁 انتهت الدورة — إجمالي المنشور: ${publishedCount}`);
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`❌ توقفت الدورة: ${err.message}`);
    process.exit(1);
  });
