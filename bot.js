const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const Parser = require('rss-parser');
const puppeteer = require('puppeteer');

const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const STUDIO_USER = process.env.STUDIO_USER;
const STUDIO_PASS = process.env.STUDIO_PASS;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const STUDIO_LOGIN_URL = 'https://news.moamlatone.com/studio';
const STUDIO_NEW_URL = 'https://news.moamlatone.com/studio/#/new';

const RSS_FEEDS = [
  'https://www.youm7.com/rss/SectionRss?SectionID=297',
  'https://www.youm7.com/rss/SectionRss?SectionID=319',
  'https://www.youm7.com/rss/SectionRss?SectionID=203'
];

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

async function sendTelegramAlert(title, category, postUrl) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const message = `✅ *تم نشر خبر جديد على معاملات ون*\n\n📰 *العنوان:* ${title}\n📂 *القسم:* ${category}\n🔗 *الرابط:* ${postUrl}`;
  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;

  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text: message,
      parse_mode: 'Markdown'
    })
  }).catch(err => console.error('خطأ في إرسال إشعار تليجرام:', err.message));
}

async function rewriteNewsWithGemini(title, content) {
  const prompt = `أنت رئيس تحرير اقتصادي محترف لموقع "معاملات ون".
أعد صياغة الخبر الاقتصادي التالي بأسلوب صحفي حصري وجذاب ومتوافق مع السيو (SEO)، مع الحفاظ التام على الأرقام والحقائق دون أي اختلاق.
أرجع النتيجة بصيغة JSON فقط بالشكل التالي دون أي نصوص إضافية:
{
  "title": "عنوان صحفي جذاب ومختصر",
  "summary": "مقدمة موجزة للخبر في سطرين",
  "body": "نص الخبر الكامل مقسم لفقرات احترافية",
  "category": "اقتصاد"
}

العنوان الأصلي: ${title}
التفاصيل: ${content}`;

  const models = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
  let lastError = '';

  for (const modelName of models) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json' }
      })
    });

    const data = await response.json();
    if (response.ok && data.candidates && data.candidates[0]?.content?.parts?.[0]?.text) {
      const rawText = data.candidates[0].content.parts[0].text.replace(/```json|```/g, '').trim();
      return JSON.parse(rawText);
    }
    lastError = `${modelName}: ${data.error?.message || response.statusText}`;
    console.log(`⚠️ محاولة الموديل ${lastError}`);
  }

  throw new Error(`فشل الاتصال بموديلات Gemini -> ${lastError}`);
}

async function run() {
  let published = JSON.parse(fs.readFileSync('published.json', 'utf8'));
  let targetArticle = null;
  const tempImagePath = path.join(__dirname, 'temp_cover.jpg');

  console.log('=== بدء فحص جميع مصادر الـ RSS ===');
  for (const feedUrl of RSS_FEEDS) {
    try {
      const feed = await parser.parseURL(feedUrl);
      const itemsWithImages = feed.items.filter(item => extractImageUrl(item) !== null);
      console.log(`✅ [شغال] ${feedUrl} -> إجمالي الأخبار: ${feed.items.length} | بصور: ${itemsWithImages.length}`);

      if (!targetArticle) {
        for (const item of feed.items.slice(0, 8)) {
          if (published.includes(item.link)) continue;
          const imgUrl = extractImageUrl(item);
          if (!imgUrl) continue;

          try {
            await downloadImage(imgUrl, tempImagePath);
            targetArticle = {
              link: item.link,
              title: item.title,
              content: item.contentSnippet || item.content || item.title,
              imagePath: tempImagePath
            };
            break;
          } catch (imgErr) {
            console.log(`⚠️ تعذر تحميل صورة الخبر (${item.title}): ${imgErr.message}`);
          }
        }
      }
    } catch (err) {
      console.error(`❌ [معطل أو محظور] ${feedUrl} -> السبب: ${err.message}`);
    }
  }
  console.log('===================================');

  if (!targetArticle) {
    console.log('لا توجد أخبار جديدة بصور صالحة حالياً.');
    return;
  }

  console.log(`📰 الخبر المختار للنشر: ${targetArticle.title}`);

  const rewritten = await rewriteNewsWithGemini(targetArticle.title, targetArticle.content);
  console.log(`✍️ تم إعادة الصياغة: ${rewritten.title}`);

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });

    console.log('🔐 جاري فتح الاستوديو وتسجيل الدخول...');
    await page.goto(STUDIO_LOGIN_URL, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 2000));

    const passInput = await page.$('input[type="password"]');
    if (passInput) {
      const userInput = await page.$('input[type="text"], input[type="email"], input:not([type="password"]):not([type="hidden"])');
      if (userInput) {
        await userInput.click({ clickCount: 3 });
        await userInput.type(STUDIO_USER, { delay: 30 });
      }
      await passInput.click({ clickCount: 3 });
      await passInput.type(STUDIO_PASS, { delay: 30 });

      const loginClicked = await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('button, input[type="submit"], a[role="button"]'));
        const target = btns.find(b => {
          const txt = (b.innerText || b.value || '').trim();
          return txt.includes('دخول') || txt.includes('تسجيل') || txt.toLowerCase().includes('login') || txt.toLowerCase().includes('sign');
        }) || btns[0];
        if (target) {
          target.click();
          return true;
        }
        return false;
      });

      if (!loginClicked) {
        await page.keyboard.press('Enter');
      }
      await new Promise(r => setTimeout(r, 4000));
    }

    console.log('📝 جاري الانتقال إلى صفحة إضافة خبر جديد...');
    await page.goto(STUDIO_NEW_URL, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 3000));

    const fileInput = await page.$('input[type="file"]');
    if (!fileInput) {
      const pageDebug = await page.evaluate(() => ({
        url: window.location.href,
        inputs: Array.from(document.querySelectorAll('input, textarea, button')).map(el => ({
          tag: el.tagName,
          type: el.type || '',
          placeholder: el.placeholder || '',
          text: (el.innerText || '').trim().slice(0, 30)
        }))
      }));
      console.log('🔍 عناصر الصفحة الحالية للتشخيص:', JSON.stringify(pageDebug));
      throw new Error('لم يتم العثور على حقل رفع الصورة في الاستوديو - راجع التشخيص أعلاه');
    }

    console.log('🖼️ جاري رفع الصورة البارزة...');
    await fileInput.uploadFile(targetArticle.imagePath);
    await new Promise(r => setTimeout(r, 3000));

    const titleSelector = 'input[placeholder*="عنوان"], input[name="title"], input[type="text"]';
    await page.waitForSelector(titleSelector, { timeout: 10000 });
    await page.type(titleSelector, rewritten.title, { delay: 20 });

    const editorSelector = 'textarea, [contenteditable="true"]';
    await page.waitForSelector(editorSelector, { timeout: 10000 });
    await page.type(editorSelector, rewritten.body, { delay: 10 });

    const publishClicked = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      const targetBtn = buttons.find(b => b.innerText.includes('نشر'));
      if (targetBtn) {
        targetBtn.click();
        return true;
      }
      return false;
    });

    if (!publishClicked) {
      throw new Error('لم يتم العثور على زر النشر');
    }

    await new Promise(r => setTimeout(r, 5000));

    const publishedUrl = await page.evaluate(() => {
      const linkEl = document.querySelector('a[href*="/n/"]');
      return linkEl ? linkEl.href : 'https://news.moamlatone.com';
    });

    console.log('🚀 تم النشر بنجاح! الرابط:', publishedUrl);

    await sendTelegramAlert(rewritten.title, rewritten.category, publishedUrl);

    published.push(targetArticle.link);
    if (published.length > 500) published = published.slice(-500);
    fs.writeFileSync('published.json', JSON.stringify(published, null, 2));

  } finally {
    if (fs.existsSync(tempImagePath)) fs.unlinkSync(tempImagePath);
    await browser.close();
  }
}

run().catch(err => {
  console.error('فشلت العملية:', err);
  process.exit(1);
});
