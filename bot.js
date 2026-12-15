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

const RSS_FEEDS = [
  { url: 'https://www.youm7.com/rss/SectionRss?SectionID=297', sourceName: 'اليوم السابع' },
  { url: 'https://www.youm7.com/rss/SectionRss?SectionID=319', sourceName: 'اليوم السابع' },
  { url: 'https://www.youm7.com/rss/SectionRss?SectionID=203', sourceName: 'اليوم السابع' }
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
        !cleanText.includes('تابعوا آخر أخبار')
      ) {
        paragraphs.push(cleanText);
      }
    }

    const fullText = paragraphs.slice(0, 12).join('\n\n');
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

async function sendTelegramAlert(title, category, postUrl) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    throw new Error('مفاتيح TELEGRAM_BOT_TOKEN أو TELEGRAM_CHAT_ID غير موجودة في GitHub Secrets');
  }
  const message = `✅ تم نشر خبر جديد على معاملات ONE\n\n📰 العنوان: ${title}\n📂 القسم: ${category}\n🔗 الرابط: ${postUrl}`;
  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text: message
    })
  });

  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(`فشل إرسال إشعار تليجرام (${res.status}): ${JSON.stringify(data)}`);
  }
  console.log('📩 تم إرسال إشعار تليجرام بنجاح!');
}

async function rewriteNewsWithGemini(title, fullContent) {
  const prompt = `أنت رئيس تحرير اقتصادي محترف لموقع "معاملات ONE".
أعد صياغة الخبر الاقتصادي التالي ليصبح مقالاً صحفياً شاملاً وحصرياً ومتوافقاً مع معايير السيو (SEO)، بحيث يتراوح طول النص الكامل في حقل "body" بين 300 إلى 420 كلمة (مقسم إلى 4 أو 5 فقرات مترابطة تشرح الخبر وتفاصيله وسياقه الاقتصادي بوضوح)، مع الالتزام التام بالأرقام والحقائق الواردة في النص الأصلي دون أي اختلاق.

اختر القسم الأنسب للخبر بدقة من هذه القائمة الحصرية فقط:
["اقتصاد", "بنوك", "محافظ ومدفوعات", "أسواق", "شركات", "دليلك المالي"]
(قواعد التصنيف: أخبار الذهب والعملات والبورصة والسلع -> "أسواق" | أخبار البنك المركزي والقروض والشهادات والفائدة -> "بنوك" | أخبار إنستاباي والمحافظ الإلكترونية والدفع الرقمي -> "محافظ ومدفوعات" | أخبار الشركات والاستثمارات والصفقات -> "شركات" | النصائح والشروحات -> "دليلك المالي" | الأخبار الاقتصادية العامة -> "اقتصاد").

أرجع النتيجة بصيغة JSON فقط بالشكل التالي دون أي نصوص إضافية:
{
  "title": "عنوان صحفي جذاب ومختصر",
  "summary": "ملخص موجز للخبر في سطرين يظهر في القوائم وعلى واتساب",
  "body": "نص المقال الكامل المفصل (من 4 إلى 5 فقرات غنية بالتفاصيل)",
  "category": "اسم القسم من القائمة الحصرية"
}

العنوان الأصلي: ${title}
النص والتفاصيل الكاملة:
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

  for (const feedObj of RSS_FEEDS) {
    try {
      const feed = await parser.parseURL(feedObj.url);
      for (const item of feed.items.slice(0, 8)) {
        if (published.includes(item.link)) continue;
        const imgUrl = extractImageUrl(item);
        if (!imgUrl) continue;

        try {
          await downloadImage(imgUrl, tempImagePath);
          const snippet = item.contentSnippet || item.content || item.title;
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
    console.log('لا توجد أخبار جديدة بصور صالحة حالياً.');
    return;
  }

  console.log(`📰 الخبر المختار: ${targetArticle.title} (طول النص المسحوب: ${targetArticle.content.length} حرف)`);

  const rewritten = await rewriteNewsWithGemini(targetArticle.title, targetArticle.content);
  console.log(`✍️ العنوان الجديد: ${rewritten.title} | 📂 القسم: ${rewritten.category} | طول المقال: ${rewritten.body.length} حرف`);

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

    // حفظ الرابط الأصلي في الأرشيف فور إتمام النشر في الاستوديو لمنع التكرار
    published.push(targetArticle.link);
    if (published.length > 500) published = published.slice(-500);
    fs.writeFileSync('published.json', JSON.stringify(published, null, 2));

    // جلب رابط الخبر الحقيقي بمطابقة العنوان أو استبعاد الخبر المثبت
    await page.goto('https://news.moamlatone.com', { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 2000));
    const finalPostUrl = await page.evaluate((expectedTitle) => {
      const keywords = expectedTitle.split(' ').filter(w => w.length > 3).slice(0, 3);
      const links = Array.from(document.querySelectorAll('a[href*="/n/"]'));
      const matched = links.find(a => {
        const txt = a.innerText || '';
        return keywords.some(kw => txt.includes(kw));
      });
      if (matched) return matched.href;
      const nonPinned = links.find(a => !a.href.includes('evergrow-45-billion-debt'));
      return nonPinned ? nonPinned.href : 'https://news.moamlatone.com';
    }, rewritten.title);

    console.log('🚀 رابط الخبر النهائي:', finalPostUrl);

    await sendTelegramAlert(rewritten.title, rewritten.category, finalPostUrl);

  } finally {
    if (fs.existsSync(tempImagePath)) fs.unlinkSync(tempImagePath);
    await browser.close();
  }
}

run().catch(err => {
  console.error('فشلت العملية:', err);
  process.exit(1);
});
