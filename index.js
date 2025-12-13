import pkg from 'whatsapp-web.js';
const { Client, LocalAuth, MessageMedia } = pkg;
import qrcode from 'qrcode-terminal';
import dotenv from 'dotenv';
import OpenAI from 'openai';
import mongoose from 'mongoose';
import { buildPrompt } from './prompt.js';
import ClientModel from './models/Client.js';
import { findAnswer, getKnowledgeBaseContext } from './knowledgeBase.js';

// Загружаем переменные окружения
dotenv.config();

// Инициализация OpenAI
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY
});

// ID группы для отправки файлов (получите его после запуска бота)
const GROUP_ID = process.env.GROUP_ID || null;

// Подключение к MongoDB
const connectDB = async () => {
  try {
    const mongoURI = process.env.MONGODB_URI || 'mongodb://localhost:27017/whatsapp-bot';
    await mongoose.connect(mongoURI);
    console.log('✅ Подключено к MongoDB');
  } catch (error) {
    console.error('❌ Ошибка подключения к MongoDB:', error);
    process.exit(1);
  }
};

// Инициализация WhatsApp клиента
const client = new Client({
  authStrategy: new LocalAuth({
    dataPath: './.wwebjs_auth'
  }),
  puppeteer: {
    headless: true,
    timeout: 60000, // Увеличиваем таймаут до 60 секунд
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-accelerated-2d-canvas',
      '--no-first-run',
      '--no-zygote',
      '--disable-gpu',
      '--disable-setuid-sandbox',
      '--disable-web-security',
      '--disable-features=IsolateOrigins,site-per-process'
    ],
    // Пытаемся использовать системный Chrome, если доступен
    executablePath: process.env.CHROME_PATH || undefined
  }
});

// Генерация QR кода для авторизации
client.on('qr', (qr) => {
  console.log('📱 Отсканируйте QR код для подключения к WhatsApp:');
  qrcode.generate(qr, { small: true });
});

// Успешная авторизация
client.on('ready', () => {
  console.log('✅ WhatsApp бот успешно подключен!');
  if (GROUP_ID) {
    console.log(` group ID: ${GROUP_ID}`);
  } else {
    console.log('⚠️  GROUP_ID не установлен. Файлы не будут отправляться в группу.');
  }
});

// Обработка ошибок авторизации
client.on('auth_failure', (msg) => {
  console.error('❌ Ошибка авторизации:', msg);
});

// Обработка отключения
client.on('disconnected', (reason) => {
  console.log('⚠️  Бот отключен:', reason);
});

// Определение языка сообщения
function detectLanguage(text) {
  if (!text || text.trim().length === 0) {
    return 'kz';
  }
  
  // Казахские специфические буквы
  const kazakhLetters = /[әғқңөүұһіӘҒҚҢӨҮҰҺІ]/;
  // Русские буквы
  const russianLetters = /[а-яёА-ЯЁ]/;
  
  // Казахские ключевые слова (даже без специфических букв)
  const kazakhKeywords = [
    'салем', 'салеметсіз', 'қанша', 'баға', 'төлем', 'доставка', 
    'жеткізу', 'қалай', 'калай', 'қай', 'қашан', 'қандай', 'иіс', 'исі', 'иси',
    'рахмет', 'әрине', 'иә', 'жоқ', 'болады', 'бола ма', 'құны',
    'акция', 'акція', 'сыйлық', 'жеңілдік', 'қайырлы', 'қайырлы күн',
    'ала', 'аламын', 'ала аламын', 'ше', 'қалаларға', 'басқа'
  ];
  
  const textLower = text.toLowerCase();
  
  // Проверяем наличие казахских специфических букв
  const hasKazakhLetters = kazakhLetters.test(text);
  
  // Проверяем наличие казахских ключевых слов
  const hasKazakhKeywords = kazakhKeywords.some(keyword => 
    textLower.includes(keyword.toLowerCase())
  );
  
  // Проверяем наличие русских букв
  const hasRussianLetters = russianLetters.test(text);
  
  // Если есть казахские специфические буквы ИЛИ казахские ключевые слова - казахский
  if (hasKazakhLetters || hasKazakhKeywords) {
    return 'kz';
  }
  
  // Если есть только русские буквы (без казахских признаков) - русский
  if (hasRussianLetters && !hasKazakhLetters && !hasKazakhKeywords) {
    return 'ru';
  }
  
  // По умолчанию казахский
  return 'kz';
}

// Очистка ответа от markdown-форматирования ссылок
function cleanMarkdownLinks(text) {
  if (!text) return text;
  
  let cleaned = text;
  
  // Находим все markdown-ссылки [текст](ссылка)
  const markdownLinkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;
  
  // Сначала заменяем markdown-ссылки на обычные URL
  cleaned = cleaned.replace(markdownLinkRegex, (match, linkText, url) => {
    // Если в linkText уже есть эта ссылка, просто убираем markdown
    if (linkText.includes(url)) {
      return url;
    }
    // Иначе заменяем на URL
    return url;
  });
  
  // Убираем дублирование ссылок
  const urlRegex = /(https?:\/\/[^\s\)]+)/g;
  const foundUrls = [];
  const seenUrls = new Set();
  
  cleaned = cleaned.replace(urlRegex, (match) => {
    // Нормализуем URL (убираем возможные закрывающие скобки)
    const normalizedUrl = match.replace(/[\)]+$/, '');
    
    if (seenUrls.has(normalizedUrl)) {
      // Если ссылка уже встречалась, удаляем её
      return '';
    }
    
    seenUrls.add(normalizedUrl);
    foundUrls.push(normalizedUrl);
    return normalizedUrl;
  });
  
  // Убираем лишние пробелы и переносы строк
  cleaned = cleaned.replace(/\s+/g, ' ').replace(/\n\s*\n/g, '\n\n').trim();
  
  return cleaned;
}

// Получение или создание клиента в БД
async function getOrCreateClient(chatId, language = null, phone = null) {
  try {
    let client = await ClientModel.findOne({ chatId });
    
    if (!client) {
      // Если язык не указан, определяем по умолчанию казахский
      const defaultLanguage = language || 'kz';
      client = new ClientModel({ chatId, history: [], language: defaultLanguage, phone: phone });
      await client.save();
      console.log(`📝 Создан новый клиент: ${chatId} (язык: ${defaultLanguage}, phone: ${phone || 'не указан'})`);
    } else {
      // Обновляем язык, если он изменился
      if (language && client.language !== language) {
        client.language = language;
        await client.save();
        console.log(`🌐 Язык клиента ${chatId} обновлен: ${language}`);
      }
      // Обновляем phone, если он передан и отличается от сохраненного
      if (phone && client.phone !== phone) {
        client.phone = phone;
        await client.save();
        console.log(`📱 Phone клиента ${chatId} обновлен: ${phone}`);
      }
    }
    
    return client;
  } catch (error) {
    console.error('Ошибка при работе с клиентом в БД:', error);
    throw error;
  }
}

// Получение ответа (сначала проверяем локальную базу, потом GPT)
async function getResponse(userMessage, chatId, phone = null) {
  try {
    // Определяем язык сообщения
    const detectedLanguage = detectLanguage(userMessage);
    
    // Получаем или создаем клиента в БД с сохранением языка
    const client = await getOrCreateClient(chatId, detectedLanguage, phone);
    
    // Используем сохраненный язык клиента (или определенный, если язык еще не сохранен)
    const clientLanguage = client.language || detectedLanguage;
    
    // Используем сохраненный phone клиента
    const clientPhone = client.phone || phone;
    
    // Сначала проверяем локальную базу знаний с учетом языка клиента
    const localAnswer = findAnswer(userMessage, clientLanguage);
    
    if (localAnswer) {
      console.log(`✅ Ответ найден в локальной базе знаний (язык: ${clientLanguage})`);
      
      // Сохраняем в историю с phone
      await client.addToHistory(userMessage, localAnswer, clientPhone);
      
      return localAnswer;
    }

    // Если ответ не найден локально, обращаемся к GPT
    console.log(`🤖 Обращение к GPT... (язык: ${clientLanguage})`);
    return await getGPTResponse(userMessage, chatId, clientLanguage, clientPhone);
    
  } catch (error) {
    console.error('Ошибка при получении ответа:', error);
    const language = detectLanguage(userMessage);
    if (language === 'ru') {
      return 'Извините, произошла ошибка при обработке вашего запроса. Попробуйте позже.';
    }
    return 'Кешіріңіз, сұрағыңызды өңдеу кезінде қате пайда болды. Кейінірек қайталап көріңіз.';
  }
}

// Получение ответа от GPT
async function getGPTResponse(userMessage, chatId, language = 'kz', phone = null) {
  try {
    // Получаем или создаем клиента в БД
    const client = await getOrCreateClient(chatId, language, phone);
    
    // Используем сохраненный язык клиента
    const clientLanguage = client.language || language;
    
    // Используем сохраненный phone клиента
    const clientPhone = client.phone || phone;
    
    // Получаем историю разговора
    const history = client.getHistoryForGPT();
    
    // Получаем контекст из базы знаний для GPT
    const knowledgeContext = getKnowledgeBaseContext(clientLanguage);
    
    // Формируем сообщения для OpenAI API
    const messages = [
      {
        role: 'system',
        content: buildPrompt('', [], clientLanguage) + knowledgeContext
      },
      ...history.slice(-5), // Берем последние 5 сообщений для контекста
      {
        role: 'user',
        content: userMessage
      }
    ];

    // Запрос к OpenAI
    const completion = await openai.chat.completions.create({
      model: process.env.GPT_MODEL || 'gpt-3.5-turbo',
      messages: messages,
      temperature: 0.7,
      max_tokens: 500
    });

    let response = completion.choices[0].message.content;

    // Очищаем ответ от markdown-форматирования
    response = cleanMarkdownLinks(response);

    // Сохраняем в историю через метод модели с phone
    await client.addToHistory(userMessage, response, clientPhone);

    return response;
  } catch (error) {
    console.error('Ошибка при обращении к GPT:', error);
    return 'Извините, произошла ошибка при обработке вашего запроса. Попробуйте позже.';
  }
}

// Отправка файла в группу
async function sendFileToGroup(media, chatId, fileName, phone = null) {
  if (!GROUP_ID) {
    console.log('⚠️  GROUP_ID не установлен, файл не отправлен в группу');
    return;
  }

  try {
    const groupChat = await client.getChatById(GROUP_ID);
    
    // Получаем phone из клиента, если не передан
    let phoneNumber = phone;
    if (!phoneNumber) {
      const clientData = await ClientModel.findOne({ chatId });
      if (clientData && clientData.phone) {
        phoneNumber = clientData.phone;
      } else {
        // Fallback: извлекаем номер из chatId
        phoneNumber = chatId.split('@')[0];
      }
    }
    
    // Создаем ссылку на чат клиента
    const chatLink = `https://wa.me/${phoneNumber}`;
    
    const message = `📎 Файл от клиента\n📄 Имя файла: ${fileName}\n💬 Чат: ${chatLink}`;
    
    await groupChat.sendMessage(message);
    await groupChat.sendMessage(media);
    
    console.log(`✅ Файл отправлен в группу от ${chatId} (phone: ${phoneNumber})`);
  } catch (error) {
    console.error('Ошибка при отправке файла в группу:', error);
  }
}

client.on('message_create', async (message) => {
  if (message.fromMe) {
    const chatId = message.to;
    const thumbsUpEmojis = ['👍', '👍🏻', '👍🏼', '👍🏽', '👍🏾', '👍🏿'];
    try {
        if (thumbsUpEmojis.includes(message.body.trim())) {
            let client = await ClientModel.findOne({ chatId });
            if (client) {
                client.status = !client.status;
                await client.save();
            } else {
                client = new ClientModel({ chatId, status: true });
                await client.save();
            }
        }
    } catch (error) {
        console.error("Ошибка при обработке message_create:", error);
    }
  }
});

// Обработка входящих сообщений
client.on('message', async (message) => {
  try {
    console.log(message);
    
    const chat = await message.getChat();
    const phone = chat.name.replace(/\D/g, '');
    // Используем chat.id._serialized для получения правильного chatId
    const chatId = message.from;

    const candidateClient = await ClientModel.findOne({ chatId });
    if (candidateClient && candidateClient.status) {
      return;
    }

    if (message.body.toLowerCase().includes('restart')) {
      await ClientModel.deleteOne({ chatId });
      console.log('✅ История сообщений очищена');
      return;
    }
    
    // // Если сообщение из группы, выводим ID группы для настройки
    // if (chat.isGroup) {
    //   console.log(`\n📌 ID группы: ${chat.id._serialized}`);
    //   console.log(`   Название группы: ${chat.name}`);
    //   console.log(`   Скопируйте ID группы в .env файл как GROUP_ID\n`);
    //   return;
    // }

    // Проверяем, есть ли медиа (файл, изображение, видео и т.д.)
    if (message.hasMedia) {
      console.log(`📎 Получен файл от ${chatId}`);
      
      try {
        const media = await message.downloadMedia();
        const fileName = message.body || `file_${Date.now()}`;
        
        // Получаем или создаем клиента для получения phone
        const clientData = await getOrCreateClient(chatId, null, phone);
        
        // Отправляем файл в группу с ссылкой на чат (используя phone)
        await sendFileToGroup(media, chatId, fileName, clientData.phone || phone);
        
        // Отмечаем, что клиент отправил файл
        clientData.hasSentFile = true;
        await clientData.save();
        
        // Отправляем подтверждение клиенту
        await message.reply('✅ Ваш файл получен и передан в службу поддержки. Мы свяжемся с вами в ближайшее время!');
      } catch (error) {
        console.error('Ошибка при обработке медиа:', error);
        await message.reply('❌ Произошла ошибка при обработке вашего файла. Попробуйте отправить его еще раз.');
      }
      return;
    }

    // Обрабатываем текстовые сообщения
    const userMessage = message.body.trim();
    
    // Игнорируем пустые сообщения
    if (!userMessage) {
      return;
    }

    // Определяем язык сообщения
    const detectedLanguage = detectLanguage(userMessage);
    
    // Получаем или создаем клиента с сохранением языка
    const clientData = await getOrCreateClient(chatId, detectedLanguage, phone);
    const clientLanguage = clientData.language || detectedLanguage;

    // Проверяем приветствие - ОБЯЗАТЕЛЬНО отвечаем приветственным сообщением
    const greetingKeywords = clientLanguage === 'ru' 
      ? ['здравствуйте', 'привет', 'добрый день', 'доброе утро', 'добрый вечер', 'доброе']
      : ['сәлем', 'сәлеметсіз', 'қайырлы', 'салем', 'салеметсіз', 'салеметсіз бе', 'салеметсізбе'];
    
    const isGreeting = greetingKeywords.some(keyword => 
      userMessage.toLowerCase().includes(keyword.toLowerCase())
    );

    if (isGreeting) {
      // Отвечаем приветственным сообщением
      const greetingMessage = clientLanguage === 'ru'
        ? 'Здравствуйте! Хит масло парфюм, в наличии в Алматы🥰 акционная цена только сегодня: 14.000тг'
        : 'Сәлеметсіз бе?! Хит масло парфюм, Алматы қасында в наличии бар🥰 акция бағасымен тек бүгін: 14.000тг';
      
      await client.sendMessage(chatId, greetingMessage);
      
      // Сохраняем в историю с phone
      const clientPhone = clientData.phone || phone;
      await clientData.addToHistory(userMessage, greetingMessage, clientPhone);
      
      console.log(`👋 Приветствие от ${chatId} (язык: ${clientLanguage})`);
      return;
    }

    // Проверяем, написал ли клиент "оплатил" или похожие слова
    const paymentKeywords = ['оплатил', 'төледім', 'оплата', 'төлем', 'төледі', 'оплатила', 'перевел', 'перевела'];
    const isPaymentMessage = paymentKeywords.some(keyword => 
      userMessage.toLowerCase().includes(keyword.toLowerCase())
    );

    if (isPaymentMessage) {
      // ВАЖНО: Обновляем данные клиента из БД, чтобы получить актуальное значение hasSentFile
      await clientData.save(); // Сохраняем возможные изменения
      const updatedClient = await ClientModel.findOne({ chatId });
      
      // Используем уже полученные данные клиента
      const clientLanguage = clientData.language || detectedLanguage;
      const clientPhone = clientData.phone || phone;
      
      // КРИТИЧЕСКИ ВАЖНО: До тех пор, пока hasSentFile: false, мы НЕ утверждаем оплату
      // Всегда просим файл, пока он не был отправлен
      if (!updatedClient.hasSentFile) {
        // Клиент написал "оплатил", но файл еще не отправлен - просим файл
        const requestFileMessage = clientLanguage === 'ru' 
          ? 'Спасибо! Пожалуйста, отправьте чек (скриншот) оплаты для проверки 🥰'
          : 'Рахмет! Төлем чекін (скриншот) жіберіңізші, тексерейік 🥰';
        await client.sendMessage(chatId, requestFileMessage);
        
        // Сохраняем в историю с phone
        await updatedClient.addToHistory(userMessage, requestFileMessage, clientPhone);
        
        console.log(`📋 Запрошен файл от ${chatId} (написал "оплатил", но hasSentFile: false, язык: ${clientLanguage})`);
        return;
      } else {
        // ТОЛЬКО если hasSentFile: true - подтверждаем оплату и говорим что менеджер свяжется
        const managerWillContactMessage = clientLanguage === 'ru'
          ? 'Спасибо! Мы проверяем ваш платеж. Менеджер свяжется с вами в ближайшее время 🥰'
          : 'Рахмет! Төлеміңізді тексеріп жатырмыз. Жақын арада менеджер сізбен байланысады 🥰';
        await client.sendMessage(chatId, managerWillContactMessage);
        
        // Сохраняем в историю с phone
        await updatedClient.addToHistory(userMessage, managerWillContactMessage, clientPhone);
        
        console.log(`✅ Подтверждена оплата от ${chatId} (hasSentFile: true, файл был отправлен, язык: ${clientLanguage})`);
        return;
      }
    }

    // console.log(`💬 Сообщение от ${contact.pushname || contact.number} (${chatId}): ${userMessage}`);

    // Получаем ответ (сначала проверяем локальную базу, потом GPT) с phone
    const clientPhone = clientData.phone || phone;
    const response = await getResponse(userMessage, chatId, clientPhone);
    
    // Отправляем ответ клиенту
    await client.sendMessage(chatId, response);
    
    console.log(`✅ Ответ отправлен: ${response.substring(0, 50)}...`);
    
  } catch (error) {
    console.error('Ошибка при обработке сообщения:', error);
    try {
      await message.reply('❌ Произошла ошибка. Попробуйте позже.');
    } catch (replyError) {
      console.error('Ошибка при отправке сообщения об ошибке:', replyError);
    }
  }
});

// Обработка ошибок
client.on('error', (error) => {
  console.error('Ошибка клиента WhatsApp:', error);
});

// Запуск бота
async function startBot() {
  try {
    // Сначала подключаемся к MongoDB
    await connectDB();
    
    // Затем инициализируем WhatsApp клиента
    console.log('🚀 Запуск WhatsApp бота...');
    client.initialize();
  } catch (error) {
    console.error('❌ Ошибка при запуске бота:', error);
    process.exit(1);
  }
}

startBot();

// Обработка завершения процесса
process.on('SIGINT', async () => {
  console.log('\n⏹️  Остановка бота...');
  await client.destroy();
  await mongoose.connection.close();
  console.log('✅ Соединение с MongoDB закрыто');
  process.exit(0);
});

