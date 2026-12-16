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

// عدد الأخبار المطلوب نشرها في كل دورة تشغيل
const ARTICLES_PER_RUN = 3;

const SITE_CATEGORIES = [
  'اقتصاد',
  'بنوك',
  'محافظ ومدفوعات',
  'أسواق',
  'شركات',
  'دليلك المالي'
];

// مصادر اقتصادية ومصرفية متعددة (اليوم السابع، المصري اليوم، مصراوي، الأهرام، جوجل نيوز الاقتصادي)
const RSS_FEEDS = [
  { url: 'https://www.youm7.com/rss/SectionRss?SectionID=297', sourceName: 'اليوم السابع', strictFilter: false },
  { url: 'https://www.youm7.com/rss/SectionRss?SectionID=332', sourceName: 'اليوم السابع', strictFilter: false },
  { url: 'https://www.almasryalyoum.com/rss/rssfeeds?sectionId=4', sourceName: 'المصري اليوم', strictFilter: false },
  { url: 'https://www.masrawy.com/rss/feed/223', sourceName: 'مصراوي', strictFilter: false },
  { url: 'https://gate.ahram.org.eg/Rss/24.aspx', sourceName: 'بوابة الأهرام', strictFilter: false },
  { url: 'https://news.google.com/rss/search?q=البنك+المركزي+المصري+OR+بنوك+مصر&hl=ar&gl=EG&ceid=EG:ar', sourceName: 'اقتصاد وبنوك', strictFilter: false },
  { url: 'https://news.google.com/rss/search?q=إنستاباي+OR+محافظ+إلكترونية+OR+المدفوعات+الرقمية+مصر&hl=ar&gl=EG&ceid=EG:ar', sourceName: 'تكنولوجيا مالية', strictFilter: false },
  { url: 'https://news.google.com/rss/search?q=استثمارات+OR+شركات+OR+البورصة+المصرية&hl=ar&gl=EG&ceid=EG:ar', sourceName: 'أسواق وشركات', strictFilter: false }
];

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

// سحب النص الكامل + صورة الغلاف (og:image) مباشرة من صفحة الخبر
async function scrapeArticleDetails(articleUrl, fallbackText, rssImageUrl) {
  try {
    const res = await fetch(articleUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
      }
    });
    if (!res.ok) return { text: fallbackText, imageUrl: rssImageUrl, finalUrl: articleUrl };

    const finalUrl = res.url || articleUrl;
    const html = await res.text();

    // 1. استخراج صورة الغلاف من وسوم الميتا (og:image / twitter:image) إذا لم تتوفر في RSS
    let imageUrl = rssImageUrl;
    if (!imageUrl) {
      const ogMatch =
        html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ||
        html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
      if (ogMatch && ogMatch[1] && ogMatch[1].startsWith('http') && !ogMatch[1].includes('google') && !ogMatch[1].includes('logo')) {
        imageUrl = ogMatch[1];
      }
    }

    // 2. استخراج فقرات المقال <p>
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

async function sendTelegramAlertSilently(title, category, postUrl) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  try {
    const message = `✅ تم نشر خبر جديد على معاملات ONE\n\n📰 العنوان: ${title}\n📂 القسم: ${category}\n🔗 الرابط: ${postUrl}`;
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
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
      return { title, summary: summary || title, body, category: category || 'اقتصاد' };
    }
    throw e;
  }
}

async function rewriteNewsWithGemini(title, fullContent) {
  const prompt = `أنت رئيس تحرير اقتصادي وخبير سيو (SEO) لموقع "معاملات ONE" المتخصص في الاقتصاد والبنوك والمدفوعات.
أعد صياغة الخبر التالي ليصبح مقالاً صحفياً حصرياً عالي الجودة ومتوافقاً مع معايير Google SEO:

1. العنوان (title): عنوان صحفي قوي وجذاب (45–65 حرفاً)، يبدأ بالكلمة المفتاحية الأهم، بدون علامات تنصيص مزدوجة داخل النص.
2. الملخص (summary): وصف تعريفي في سطرين (130–160 حرفاً) يلخص جوهر الخبر.
3. نص المقال (body): مقال تحليلي من 350 إلى 480 كلمة مقسم إلى 4 أو 5 فقرات مترابطة بأسلوب الهرم المقلوب، يوضح الأرقام والسياق الاقتصادي وتأثيره، دون مقدمات مكررة.
4. التصنيف (category): اختر قسماً واحداً فقط من: ["بنوك", "محافظ ومدفوعات", "شركات", "أسواق", "دليلك المالي", "اقتصاد"].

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
          responseSchema: {
            type: 'OBJECT',
            properties: {
              title: { type: 'STRING' },
              summary: { type: 'STRING' },
              body: { type: 'STRING' },
              category: { type: 'STRING', enum: SITE_CATEGORIES }
            },
            required: ['title', 'summary', 'body', 'category']
          },
          temperature: 0.4
        }
      })
    });

    const data = await response.json();
    if (response.ok && data.candidates && data.candidates[0]?.content?.parts?.[0]?.text) {
      const parsed = safeParseGeminiJson(data.candidates[0].content.parts[0].text);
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
  const articlesQueue = [];
  const shuffledFeeds = shuffleArray(RSS_FEEDS);

  console.log(`=== بدء جمع ${ARTICLES_PER_RUN} أخبار متنوعة من ${shuffledFeeds.length} مصادر ===`);

  for (const feedObj of shuffledFeeds) {
    if (articlesQueue.length >= ARTICLES_PER_RUN) break;

    try {
      const feed = await parser.parseURL(feedObj.url);
      const candidates = shuffleArray(feed.items.slice(0, 8));

      for (const item of candidates) {
        if (published.includes(item.link) || articlesQueue.some(a => a.link === item.link)) continue;

        const snippet = item.contentSnippet || item.content || item.title;
        const rssImg = extractImageFromRss(item);
        const details = await scrapeArticleDetails(item.link, snippet, rssImg);

        if (!details.imageUrl) continue;

        const tempImg = path.join(__dirname, `temp_cover_${articlesQueue.length}.jpg`);
        try {
          await downloadImage(details.imageUrl, tempImg);
          articlesQueue.push({
            link: item.link,
            finalUrl: details.finalUrl,
            title: item.title,
            content: details.text,
            sourceName: feedObj.sourceName,
            imagePath: tempImg
          });
          console.log(`✅ [${articlesQueue.length}/${ARTICLES_PER_RUN}] جاهز من (${feedObj.sourceName}): ${item.title}`);
          break; // خبر واحد من كل مصدر في الدورة لضمان التنوع
        } catch (imgErr) {
          if (fs.existsSync(tempImg)) fs.unlinkSync(tempImg);
        }
      }
    } catch (err) {
      console.log(`⚠️ تخطي المصدر (${feedObj.sourceName}): ${err.message}`);
    }
  }

  if (articlesQueue.length === 0) {
    console.log('لا توجد أخبار جديدة بصور صالحة في هذه الدورة.');
    return;
  }

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 950 });

    // تسجيل الدخول مرة واحدة لكل الدفعة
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

    // نشر الأخبار واحداً تلو الآخر
    for (const article of articlesQueue) {
      try {
        console.log(`\n🔄 جاري صياغة ونشر: ${article.title}`);
        const rewritten = await rewriteNewsWithGemini(article.title, article.content);
        console.log(`✍️ العنوان: ${rewritten.title} | 📂 القسم: ${rewritten.category}`);

        await page.goto(STUDIO_NEW_URL, { waitUntil: 'networkidle2' });
        await new Promise(r => setTimeout(r, 3000));

        const fileInput = await page.$('input[type="file"]');
        if (!fileInput) throw new Error('لم يتم العثور على حقل رفع صورة الغلاف');
        await fileInput.uploadFile(article.imagePath);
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

        await fillByPlaceholderOrSelector(page, ['input[placeholder*="البنك المركزي"]'], article.sourceName);
        await fillByPlaceholderOrSelector(page, ['input[placeholder*="https://"]'], article.finalUrl);

        await new Promise(r => setTimeout(r, 1500));

        const publishClicked = await page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll('button'));
          const publishBtn = buttons.find(b => (b.innerText || '').trim() === 'نشر');
          if (publishBtn) { publishBtn.click(); return true; }
          return false;
        });

        if (!publishClicked) throw new Error('لم يتم العثور على زر "نشر"');

        await new Promise(r => setTimeout(r, 4500));

        published.push(article.link);
        if (published.length > 600) published = published.slice(-600);
        fs.writeFileSync('published.json', JSON.stringify(published, null, 2));

        console.log(`🚀 تم نشر الخبر بنجاح في قسم (${rewritten.category})!`);
        await sendTelegramAlertSilently(rewritten.title, rewritten.category, 'https://news.moamlatone.com');
      } catch (artErr) {
        console.error(`❌ تعذر نشر أحد الأخبار: ${artErr.message}`);
      }
    }
  } finally {
    for (const article of articlesQueue) {
      if (fs.existsSync(article.imagePath)) fs.unlinkSync(article.imagePath);
    }
    await browser.close();
  }
}

run().catch(err => {
  console.error('فشلت العملية:', err);
  process.exit(1);
});
