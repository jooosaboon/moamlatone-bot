const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const Parser = require('rss-parser');
const puppeteer = require('puppeteer');

const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const STUDIO_USER = (process.env.STUDIO_USER || '').trim();
const STUDIO_PASS = (process.env.STUDIO_PASS || '').trim();
const TELEGRAM_BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const TELEGRAM_CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();

const STUDIO_LOGIN_URL = 'https://news.moamlatone.com/studio';
const STUDIO_NEW_URL = 'https://news.moamlatone.com/studio/#/new';

const SITE_CATEGORIES = [
  'اقتصاد',
  'بنوك',
  'محافظ ومدفوعات',
  'أسواق',
  'شركات',
  'دليلك المالي'
];

// مصادر RSS متنوعة لتغطية كافة أقسام الموقع (بنوك، شركات، مدفوعات، أسواق، اقتصاد)
const RSS_FEEDS = [
  { url: 'https://www.youm7.com/rss/SectionRss?SectionID=297', sourceName: 'اليوم السابع' }, // اقتصاد وبورصة
  { url: 'https://www.youm7.com/rss/SectionRss?SectionID=319', sourceName: 'اليوم السابع' }, // أخبار عاجلة
  { url: 'https://www.youm7.com/rss/SectionRss?SectionID=203', sourceName: 'اليوم السابع' }, // أخبار مصر
  { url: 'https://www.youm7.com/rss/SectionRss?SectionID=332', sourceName: 'اليوم السابع' }, // عقارات واستثمار
  { url: 'https://www.youm7.com/rss/SectionRss?SectionID=328', sourceName: 'اليوم السابع' }  // علوم وتكنولوجيا ومدفوعات
];

// خلط ترتيب المصادر في كل تشغيل لتجنب التركيز على قسم واحد
function shuffleArray(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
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

// فلترة الأخبار غير الاقتصادية من الأقسام العامة
function isEconomicOrFinancialTopic(title, snippet) {
  const text = `${title} ${snippet}`;
  const keywords = [
    'بنك', 'المركزي', 'فائدة', 'شهادات', 'قرض', 'تمويل', 'ائتمان',
    'دولار', 'عملة', 'صرف', 'ذهب', 'عيار', 'سبائك', 'بورصة', 'أسهم', 'مؤشر',
    'اقتصاد', 'تضخم', 'استثمار', 'شركة', 'شركات', 'أرباح', 'ميزانية', 'ضرائب', 'جمارك',
    'إنستاباي', 'فوري', 'محفظة', 'محافظ', 'مدفوعات', 'تحويل', 'فيزا', 'ماستركارد', 'تكنولوجيا مالية',
    'عقار', 'عقارات', 'طرح', 'أراضي', 'إسكان', 'صادرات', 'واردات', 'بترول', 'غاز', 'وقود', 'كهرباء', 'أسعار'
  ];
  return keywords.some(kw => text.includes(kw));
}

function extractImageUrl(item) {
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

async function fetchFullArticleText(articleUrl, fallbackText) {
  try {
    const res = await fetch(articleUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
      }
    });
    if (!res.ok) return fallbackText;
    const html = await res.text();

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
    return fullText.length > fallbackText.length ? fullText : fallbackText;
  } catch (err) {
    return fallbackText;
  }
}

function downloadImage(url, dest) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    const file = fs.createWriteStream(dest);
    client.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return downloadImage(res.headers.location, dest).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        fs.unlink(dest, () => {});
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve(dest)));
    }).on('error', (err) => {
      fs.unlink(dest, () => {});
      reject(err);
    });
  });
}

// إشعار تليجرام اختياري في الخلفية دون تعطيل العملية أبداً
async function sendTelegramAlertSilently(title, category, postUrl) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  try {
    const message = `✅ تم نشر خبر جديد على معاملات ONE\n\n📰 العنوان: ${title}\n📂 القسم: ${category}\n🔗 الرابط: ${postUrl}`;
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text: message })
    });
  } catch (err) {
    console.log('ℹ️ تم تجاوز إشعار تليجرام:', err.message);
  }
}

async function rewriteNewsWithGemini(title, fullContent) {
  const prompt = `أنت رئيس تحرير اقتصادي وخبير سيو (SEO) لموقع "معاملات ONE" المتخصص في الشأن الاقتصادي والمالي.
مهمتك إعادة صياغة الخبر التالي ليصبح مقالاً صحفياً حصرياً عالي الجودة ومتصدر لنتائج البحث (Google SEO)، وفق القواعد الصارمة التالية:

1. **العنوان (title):**
   - عنوان صحفي قوي وجذاب يتراوح طوله بين 45 و65 حرفاً.
   - ضع الكلمة المفتاحية الأهم في بداية العنوان (مثال: "البنك المركزي يعلن..."، "سعر الدولار اليوم..."، "شركة ... تطلق...").
   - ممنوع استخدام علامات التعجب المبالغ فيها أو العناوين المضللة.

2. **الملخص (summary):**
   - وصف تعريفي (Meta Description) احترافي في سطرين (130 إلى 160 حرفاً) يلخص جوهر الخبر ويشجع على القراءة.

3. **نص المقال (body):**
   - مقال تحليلي غني يتراوح طوله بين 350 و480 كلمة مقسم إلى 4 أو 5 فقرات مترابطة.
   - ابدأ مباشرة بأهم معلومة أو رقم بأسلوب الهرم المقلوب، وتجنب تماماً العبارات الافتتاحية المكررة مثل ("في إطار"، "شهدت الساعات الماضية"، "يعد هذا الخبر").
   - وزع الكلمات المفتاحية ذات الصلة بشكل طبيعي داخل الفقرات، واشرح السياق الاقتصادي وتأثير القرار أو الخبر على السوق أو المستهلك.
   - التزم التزاماً تاماً بالأرقام والأسماء والتواريخ الواردة في النص الأصلي دون أي اختلاق.

4. **التصنيف الدقيق (category):**
   اختر قسماً واحداً فقط من هذه القائمة الحصرية بدقة شديدة:
   ["بنوك", "محافظ ومدفوعات", "شركات", "أسواق", "دليلك المالي", "اقتصاد"]
   - "بنوك": قرارات البنك المركزي، أسعار الفائدة، شهادات الادخار، القروض، نتائج أعمال البنوك، القطاع المصرفي.
   - "محافظ ومدفوعات": إنستاباي (InstaPay)، المحافظ الإلكترونية، الدفع الرقمي، بطاقات البنوك، التكنولوجيا المالية (Fintech)، التحويلات.
   - "شركات": أخبار الشركات، المصانع، الاستثمارات العقارية والصناعية، الصفقات، الاستحواذات، التوسعات.
   - "أسواق": أسعار الذهب، أسعار العملات والصرف، البورصة المصرية، السلع، النفط والطاقة.
   - "دليلك المالي": النصائح المالية، شرح القوانين الضريبية أو الجمركية، خطوات التقديم على خدمات مالية، التوعية المالية.
   - "اقتصاد": المؤشرات الاقتصادية الكلية، التضخم، الموازنة العامة، الصادرات والواردات، التقارير الاقتصادية العامة.

أرجع النتيجة بصيغة JSON فقط بالشكل التالي:
{
  "title": "...",
  "summary": "...",
  "body": "...",
  "category": "..."
}

العنوان الأصلي: ${title}
النص الكامل للمصدر:
${fullContent}`;

  const models = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
  let lastError = '';

  for (const modelName of models) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.45
        }
      })
    });

    const data = await response.json();
    if (response.ok && data.candidates && data.candidates[0]?.content?.parts?.[0]?.text) {
      const rawText = data.candidates[0].content.parts[0].text.replace(/```json|```/g, '').trim();
      const parsed = JSON.parse(rawText);
      if (!SITE_CATEGORIES.includes(parsed.category)) {
        parsed.category = 'اقتصاد';
      }
      return parsed;
    }
    lastError = `${modelName}: ${data.error?.message || response.statusText}`;
  }

  throw new Error(`فشل الاتصال بموديلات Gemini -> ${lastError}`);
}

async function fillByPlaceholderOrSelector(page, selectors, value, useKeyboardType = false) {
  for (const sel of selectors) {
    const el = await page.$(sel);
    if (el) {
      if (useKeyboardType) {
        await el.click();
        await page.keyboard.type(value, { delay: 3 });
      } else {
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
      }
      return sel;
    }
  }
  return null;
}

async function run() {
  let published = JSON.parse(fs.readFileSync('published.json', 'utf8'));
  let targetArticle = null;
  const tempImagePath = path.join(__dirname, 'temp_cover.jpg');

  const shuffledFeeds = shuffleArray(RSS_FEEDS);

  for (const feedObj of shuffledFeeds) {
    try {
      const feed = await parser.parseURL(feedObj.url);
      // خلط أول 10 أخبار داخل المصدر أيضاً لضمان التنوع
      const candidates = shuffleArray(feed.items.slice(0, 10));

      for (const item of candidates) {
        if (published.includes(item.link)) continue;
        const snippet = item.contentSnippet || item.content || item.title;
        if (!isEconomicOrFinancialTopic(item.title, snippet)) continue;

        const imgUrl = extractImageUrl(item);
        if (!imgUrl) continue;

        try {
          await downloadImage(imgUrl, tempImagePath);
          console.log(`🌐 جاري سحب النص الكامل للمقال من: ${item.link}`);
          const fullText = await fetchFullArticleText(item.link, snippet);

          targetArticle = {
            link: item.link,
            title: item.title,
            content: fullText,
            sourceName: feedObj.sourceName,
            imagePath: tempImagePath
          };
          break;
        } catch (imgErr) {}
      }
      if (targetArticle) break;
    } catch (err) {}
  }

  if (!targetArticle) {
    console.log('لا توجد أخبار اقتصادية جديدة بصور صالحة حالياً.');
    return;
  }

  console.log(`📰 الخبر المختار: ${targetArticle.title}`);

  const rewritten = await rewriteNewsWithGemini(targetArticle.title, targetArticle.content);
  console.log(`✍️ العنوان المحسّن للسيو: ${rewritten.title}`);
  console.log(`📂 القسم المختار: ${rewritten.category} | طول المقال: ${rewritten.body.length} حرف`);

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 950 });

    await page.goto(STUDIO_LOGIN_URL, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 2000));

    const passInput = await page.$('input[type="password"]');
    if (passInput) {
      await fillByPlaceholderOrSelector(page, ['input[type="email"]', 'input[type="text"]'], STUDIO_USER);
      await fillByPlaceholderOrSelector(page, ['input[type="password"]'], STUDIO_PASS);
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

    await page.goto(STUDIO_NEW_URL, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 3000));

    const fileInput = await page.$('input[type="file"]');
    if (!fileInput) {
      throw new Error('لم يتم العثور على حقل رفع صورة الغلاف في الاستوديو');
    }
    await fileInput.uploadFile(targetArticle.imagePath);
    console.log('🖼️ تم رفع صورة الغلاف...');
    await new Promise(r => setTimeout(r, 3000));

    await page.evaluate((catName) => {
      const selectEl = document.querySelector('select');
      if (!selectEl) return;
      const option = Array.from(selectEl.options).find(o => o.text.trim() === catName || o.text.includes(catName));
      if (option) {
        selectEl.value = option.value;
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, rewritten.category);

    await fillByPlaceholderOrSelector(page, [
      'input[placeholder*="عنوان الخبر"]',
      'textarea[placeholder*="عنوان الخبر"]',
      '[data-placeholder*="عنوان الخبر"]'
    ], rewritten.title);

    await fillByPlaceholderOrSelector(page, [
      'input[placeholder*="ملخص"]',
      'textarea[placeholder*="ملخص"]',
      '[data-placeholder*="ملخص"]'
    ], rewritten.summary || rewritten.title);

    await fillByPlaceholderOrSelector(page, [
      '[contenteditable="true"]',
      'textarea[placeholder*="اكتب نص الخبر"]',
      '.ProseMirror',
      '.ql-editor'
    ], rewritten.body, true);

    await fillByPlaceholderOrSelector(page, ['input[placeholder*="البنك المركزي"]'], targetArticle.sourceName);
    await fillByPlaceholderOrSelector(page, ['input[placeholder*="https://"]'], targetArticle.link);

    await new Promise(r => setTimeout(r, 1500));

    const publishClicked = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      const publishBtn = buttons.find(b => (b.innerText || '').trim() === 'نشر');
      if (publishBtn) {
        publishBtn.click();
        return true;
      }
      return false;
    });

    if (!publishClicked) {
      throw new Error('لم يتم العثور على زر "نشر"');
    }
    console.log('🖱️ تم الضغط على زر "نشر"...');

    await new Promise(r => setTimeout(r, 5000));

    // حفظ الرابط الأصلي في الأرشيف لمنع التكرار
    published.push(targetArticle.link);
    if (published.length > 500) published = published.slice(-500);
    fs.writeFileSync('published.json', JSON.stringify(published, null, 2));

    await page.goto('https://news.moamlatone.com', { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 2000));
    const finalPostUrl = await page.evaluate((expectedTitle) => {
      const keywords = expectedTitle.split(' ').filter(w => w.length > 3).slice(0, 3);
      const links = Array.from(document.querySelectorAll('a[href*="/n/"]'));
      const matched = links.find(a => {
        const txt = a.innerText || '';
        return keywords.some(kw => txt.includes(kw));
      });
      return matched ? matched.href : 'https://news.moamlatone.com';
    }, rewritten.title);

    console.log('🚀 تم النشر بنجاح! الرابط:', finalPostUrl);
    await sendTelegramAlertSilently(rewritten.title, rewritten.category, finalPostUrl);

  } finally {
    if (fs.existsSync(tempImagePath)) fs.unlinkSync(tempImagePath);
    await browser.close();
  }
}

run().catch(err => {
  console.error('فشلت العملية:', err);
  process.exit(1);
});
