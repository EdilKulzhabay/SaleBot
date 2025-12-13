import mongoose from 'mongoose';

// Схема для сообщения в истории
const messageSchema = new mongoose.Schema({
  role: {
    type: String,
    enum: ['user', 'assistant'],
    required: true
  },
  phone: {
    type: String,
    required: true
  },
  content: {
    type: String,
    required: true
  },
  timestamp: {
    type: Date,
    default: Date.now
  }
}, { _id: false });

// Схема для клиента
const clientSchema = new mongoose.Schema({
  chatId: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  history: {
    type: [messageSchema],
    default: [],
    maxlength: 10 // Ограничиваем максимум 10 сообщений
  },
  status: {
    type: Boolean,
    default: false
  },
  hasSentFile: {
    type: Boolean,
    default: false
  },
  language: {
    type: String,
    enum: ['kz', 'ru'],
    default: 'kz'
  }
}, { timestamps: true });

// Метод для добавления сообщений в историю (автоматически ограничивает до 10)
clientSchema.methods.addToHistory = function(userMessage, assistantMessage) {
  this.history.push(
    { role: 'user', content: userMessage },
    { role: 'assistant', content: assistantMessage }
  );
  
  // Ограничиваем историю последними 10 сообщениями
  if (this.history.length > 10) {
    this.history = this.history.slice(-10);
  }
  
  // updatedAt обновляется автоматически благодаря timestamps: true
  return this.save();
};

// Метод для получения истории в формате для OpenAI
clientSchema.methods.getHistoryForGPT = function() {
  return this.history.map(msg => ({
    role: msg.role,
    content: msg.content
  }));
};

const Client = mongoose.model('Client', clientSchema);

export default Client;

