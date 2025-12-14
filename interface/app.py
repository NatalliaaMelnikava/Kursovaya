from flask import Flask, render_template, request, jsonify, session, redirect
import os
import sys
import asyncio
import hashlib
import traceback
from datetime import datetime, timezone

# Добавляем путь к модулю chat
sys.path.append(os.path.dirname(os.path.dirname(__file__)))
from chat.graph_manager import process_message_sync, initialize_graph

app = Flask(__name__)
app.secret_key = os.environ.get('SECRET_KEY', 'dev-secret')

# Флаг инициализации графа
_graph_initialized = False

def ensure_graph_initialized():
    """Ленивая инициализация графа при первом использовании"""
    global _graph_initialized
    if not _graph_initialized:
        # Инициализация будет выполнена автоматически в process_message_sync
        # через глобальный event loop
        _graph_initialized = True


@app.route('/')
def index():
    # Always show the registration/start page on every visit
    return render_template('start.html')


@app.route('/chat', methods=['POST'])
def chat():
    print(f"Received chat request: {request.json}")
    # Убеждаемся, что граф инициализирован
    ensure_graph_initialized()
    
    data = request.json or {}
    user_message = data.get('message', '')
    current_fen = data.get('fen', None)  # Получаем текущую FEN позицию
    print(f"Processing message: {user_message[:50]}...")
    if current_fen:
        print(f"Current FEN position: {current_fen}")
    
    if not user_message:
        return jsonify({'error': 'Message is required'}), 400
    
    # Получаем username из сессии или используем дефолтный thread_id
    username = session.get('username', 'anonymous')
    
    # Создаем уникальный thread_id для пользователя на основе username
    if 'thread_id' not in session:
        # Используем username для создания стабильного thread_id
        session_hash = hashlib.md5(f"{username}_{session.get('session_id', 'default')}".encode()).hexdigest()[:8]
        session['thread_id'] = f"user_{username}_{session_hash}"
    
    thread_id = session['thread_id']
    
    try:
        # Обрабатываем сообщение через граф с передачей FEN
        print(f"Calling process_message_sync for thread_id: {thread_id}")
        response_text = process_message_sync(user_message, thread_id, current_fen)
        print(f"Got response: {response_text[:100] if response_text else 'None'}...")
        return jsonify({
            'response': response_text,
            'ts': datetime.now(timezone.utc).isoformat()
        })
    except Exception as e:
        # Логируем ошибку для отладки
        error_str = str(e).lower()
        print(f"Error processing message: {e}")
        traceback.print_exc()
        
        # Более понятные сообщения об ошибках
        if "quota" in error_str or "429" in error_str or "resourceexhausted" in error_str:
            error_message = "Превышен лимит запросов к API. Пожалуйста, попробуйте позже."
        elif "connection" in error_str or "closed" in error_str:
            error_message = "Проблема с соединением. Попробуйте еще раз."
        else:
            error_message = "Произошла ошибка при обработке сообщения. Попробуйте еще раз."
        
        return jsonify({
            'error': error_message,
            'response': error_message
        }), 500

@app.route('/login', methods=['POST'])
def login():
    data = request.json or {}
    username = data.get('username', '').strip()
    password = data.get('password', '')
    if not username:
        return jsonify({'success': False, 'error': 'Username is required'}), 400
    if not password:
        return jsonify({'success': False, 'error': 'Password is required'}), 400
    # TODO: integrate with real user DB later
    # For now, accept any password and "register" a user in session
    session['username'] = username
    # Создаем уникальный thread_id для пользователя
    session_hash = hashlib.md5(f"{username}_{session.get('session_id', 'default')}".encode()).hexdigest()[:8]
    session['thread_id'] = f"user_{username}_{session_hash}"
    return jsonify({'success': True, 'username': username})

@app.route('/logout', methods=['GET'])
def logout():
    session.pop('username', None)
    session.pop('thread_id', None)
    return jsonify({'success': True})

@app.route('/dashboard', methods=['GET'])
def dashboard():
    username = session.get('username', '')
    if not username:
        return redirect('/start')
    return render_template('index.html', username=username, need_login=False)
@app.route('/start', methods=['GET'])
def start():
    # Always show the registration/start page
    return render_template('start.html')


if __name__ == '__main__':
    app.run(debug=True)

@app.after_request
def add_header(response):
    # Prevent client-side caching to ensure registration page shows on reload
    response.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
    response.headers['Pragma'] = 'no-cache'
    return response