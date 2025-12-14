// UI interactions: toggle chat panel, AJAX chat, localStorage history

let toggleBtn, chatPanel, boardWrap, messagesEl, chatForm, chatInput;

function openChat(){
  if (!chatPanel || !boardWrap) return;
  chatPanel.classList.add('open');
  chatPanel.setAttribute('aria-hidden', 'false');
  boardWrap.style.transform = 'translateX(-30%)';
}

function closeChat(){
  if (!chatPanel || !boardWrap) return;
  chatPanel.classList.remove('open');
  chatPanel.setAttribute('aria-hidden', 'true');
  boardWrap.style.transform = 'translateX(0)';
}

// Инициализация после загрузки DOM
function init() {
  toggleBtn = document.getElementById('toggleAgent');
  chatPanel = document.getElementById('chatPanel');
  boardWrap = document.getElementById('boardWrap');
  messagesEl = document.getElementById('messages');
  chatForm = document.getElementById('chatForm');
  chatInput = document.getElementById('chatInput');
  const clearChatBtn = document.getElementById('clearChatBtn');

  if (toggleBtn && chatPanel) {
    toggleBtn.addEventListener('click', () => {
      if(chatPanel.classList.contains('open')){
        closeChat();
      } else {
        openChat();
      }
    });
  }

  if (chatForm) {
    chatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      sendMessage();
    });
  }

  if (chatInput) {
    chatInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        sendMessage();
      }
    });
  }

  if (clearChatBtn) {
    clearChatBtn.addEventListener('click', () => {
      if (confirm('Вы уверены, что хотите очистить историю чата?')) {
        clearChatHistory();
      }
    });
  }
}

// Запускаем инициализацию
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

// ---- Chat History (localStorage) ----

function loadHistory(){
  const data = localStorage.getItem('chatHistory');
  if(!data) return;
  const arr = JSON.parse(data);
  for(const msg of arr){
    addMessage(msg.text, msg.sender);
  }
}

function saveMessage(text, sender){
  const data = localStorage.getItem('chatHistory');
  let arr = data ? JSON.parse(data) : [];
  arr.push({text, sender});
  localStorage.setItem('chatHistory', JSON.stringify(arr));
}

function clearChatHistory(){
  // Очищаем localStorage
  localStorage.removeItem('chatHistory');
  // Очищаем отображение сообщений
  if (messagesEl) {
    messagesEl.innerHTML = '';
  }
}

// ---- UI helpers ----

function addMessage(text, sender){
  if (!messagesEl) return;
  const div = document.createElement('div');
  div.className = 'message ' + (sender === 'user' ? 'msg-user' : 'msg-bot');
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}


// ---- Sending messages ----

function showTypingMessage(){
  if (!messagesEl) return;
  // Удаляем предыдущий индикатор, если есть
  const existing = document.getElementById('typing-indicator');
  if (existing) {
    return; // Уже показывается
  }
  
  // Просто добавляем текстовое сообщение "печатает..."
  const indicator = document.createElement('div');
  indicator.id = 'typing-indicator';
  indicator.className = 'message msg-bot';
  indicator.textContent = 'печатает...';
  messagesEl.appendChild(indicator);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function hideTypingMessage(){
  const indicator = document.getElementById('typing-indicator');
  if (indicator) {
    indicator.remove();
  }
}

async function sendMessage(){
  if (!chatInput) return;
  const text = chatInput.value.trim();
  if(!text) return;

  addMessage(text, 'user');
  saveMessage(text, 'user');
  chatInput.value = '';
  
  // Показываем сообщение "печатает..."
  showTypingMessage();

  try{
    // Получаем текущую FEN позицию с доски
    const currentFEN = window.getCurrentFEN ? window.getCurrentFEN() : null;
    
    const res = await fetch('/chat', {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        message: text,
        fen: currentFEN
      })
    });
    const data = await res.json();
    
    // Скрываем сообщение "печатает..." перед добавлением ответа
    hideTypingMessage();
    
    if (data.response) {
      addMessage(data.response, 'bot');
      saveMessage(data.response, 'bot');
    } else {
      addMessage('Получен пустой ответ от сервера', 'bot');
    }
  }catch(e){
    // Скрываем сообщение "печатает..." при ошибке
    hideTypingMessage();
    addMessage('Ошибка соединения с сервером', 'bot');
  }
}

// Обработчики формы и ввода теперь настраиваются в initChatElements()

// ---- INIT ----
window.addEventListener('DOMContentLoaded', loadHistory);

const userButton = document.getElementById("userButton");
const sidePanel  = document.getElementById("sidePanel");
// Login modal elements
let loginModal = document.getElementById('loginModal');
let loginUsernameInput = document.getElementById('loginUsername');
let loginBtn = document.getElementById('loginBtn');
let usernameDisplay = document.getElementById('usernameDisplay');
// Init username from server
const initUsername = window.INIT_USERNAME || '';
function setInitialUsername(name){
  if(!usernameDisplay) return;
  usernameDisplay.textContent = name || (usernameDisplay.dataset.defaultText || 'User');
}
function showLoginModal(show){
  if(!loginModal){
    loginModal = document.getElementById('loginModal');
  }
  if(!loginModal) return;
  loginModal.style.display = show ? 'flex' : 'none';
}
function loginSubmit(){
  const name = (loginUsernameInput && loginUsernameInput.value.trim()) || '';
  if(!name) return;
  fetch('/login', {
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({username: name})
  }).then(res => res.json()).then(data => {
    if(data && data.success){
      // update UI
      setInitialUsername(name);
      // hide login modal and reflect in template username element
      showLoginModal(false);
      // update global init value
      window.INIT_USERNAME = name;
      // update side panel's username text
      if (usernameDisplay) usernameDisplay.textContent = name;
    } else {
      // show error or keep open
      if (loginUsernameInput) loginUsernameInput.focus();
    }
  }).catch(() => {
    if (loginUsernameInput) loginUsernameInput.focus();
  });
}

// Bind login button
if (loginBtn) loginBtn.addEventListener('click', loginSubmit);
// Initialize login state
if (initUsername) {
  setInitialUsername(initUsername);
  showLoginModal(false);
} else {
  showLoginModal(true);
  // focus input when shown
 if (loginUsernameInput) loginUsernameInput.focus();
}

// Логика кнопки: открываем/закрываем боковую панель и прячем/показываем кнопку
if (userButton && sidePanel) {
  userButton.addEventListener("click", (e) => {
    e.stopPropagation();
    sidePanel.classList.toggle("open");
    updateUserButtonVisibility();
    if (sidePanel.classList.contains("open")) {
      userButton.classList.add("hidden");
      // additional fallback: ensure it's hidden even if CSS doesn't apply
      userButton.style.display = "none";
    } else {
      userButton.classList.remove("hidden");
      userButton.style.display = "";
    }
  });

  // клики внутри панели не должны закрывать её
  sidePanel.addEventListener("click", (e) => {
    e.stopPropagation();
  });

  // закрывать кликом вне панели
  document.addEventListener("click", () => {
    if (!sidePanel.classList.contains("open")) return;
    sidePanel.classList.remove("open");
    userButton.classList.remove("hidden");
    userButton.style.display = "";
    updateUserButtonVisibility();
  });
}

// Additional reliability: always sync button visibility with panel state
function updateUserButtonVisibility(){
  if(!userButton || !sidePanel) return;
  const isOpen = sidePanel.classList.contains("open");
  if(isOpen){
    userButton.classList.add("hidden");
    // Override any CSS that might use !important
    try {
      userButton.style.setProperty('display', 'none', 'important');
    } catch(e) {
      // fallback for really old browsers
      userButton.style.display = "none";
    }
  } else {
    userButton.classList.remove("hidden");
    // Remove the inline override to fall back to CSS defaults
    userButton.style.removeProperty('display');
  }
}

// Observe changes to the side panel's class attribute to keep button in sync
const panelObserver = new MutationObserver((mutations) => {
  for(const m of mutations){
    if(m.attributeName === 'class'){
      updateUserButtonVisibility();
    }
  }
});
panelObserver.observe(sidePanel, { attributes: true });
// Also run once on load
updateUserButtonVisibility();

// Expose toggle for external scripts (e.g., chess.js) to keep UI in sync
window.notifyUserPanelToggle = function() {
  if (!sidePanel || !userButton) return;
  sidePanel.classList.toggle('open');
  updateUserButtonVisibility();
}

// Initialize login state on load
if (typeof window.NEED_LOGIN !== 'undefined' && window.NEED_LOGIN || typeof window.FORCE_LOGIN !== 'undefined' && window.FORCE_LOGIN) {
  // Force show login modal on first load when needed
  showLoginModal(true);
  if (loginUsernameInput) loginUsernameInput.focus();
} else if (typeof window.INIT_USERNAME !== 'undefined' && window.INIT_USERNAME) {
  // set username in UI
  const uname = window.INIT_USERNAME;
  const unameEl = document.getElementById('usernameDisplay');
  if (unameEl) unameEl.textContent = uname;
  // hide login modal if present
  if (typeof loginModal !== 'undefined' && loginModal) loginModal.style.display = 'none';
}

// Ensure login modal shows after DOM is ready (in case DOM wasn’t ready during initial check)
window.addEventListener('DOMContentLoaded', () => {
  console.log('DEBUG load state', {
    NEED_LOGIN: window.NEED_LOGIN,
    INIT_USERNAME: window.INIT_USERNAME
  });
  if (typeof window.NEED_LOGIN !== 'undefined' && window.NEED_LOGIN) {
    showLoginModal(true);
    if (loginUsernameInput) loginUsernameInput.focus();
  } else if (typeof window.INIT_USERNAME !== 'undefined' && window.INIT_USERNAME) {
    setInitialUsername(window.INIT_USERNAME);
    showLoginModal(false);
    if (usernameDisplay) usernameDisplay.textContent = window.INIT_USERNAME;
  }
});
