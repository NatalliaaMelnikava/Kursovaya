"""
Модуль для управления графом чата и интеграции с Flask
"""
import os
import sys
import asyncio
from typing import Optional

# Добавляем корень проекта в sys.path для импорта локальных модулей
# ДО всех остальных импортов
_current_dir = os.path.dirname(os.path.abspath(__file__))
project_root = os.path.dirname(_current_dir)

# Добавляем project_root в sys.path если его там нет
if project_root not in sys.path:
    sys.path.insert(0, project_root)

# Также добавляем текущую рабочую директорию на случай, если скрипт запускается из другой папки
cwd = os.getcwd()
if cwd not in sys.path:
    sys.path.insert(0, cwd)

from dotenv import load_dotenv
from langgraph.prebuilt import create_react_agent
from langchain.chat_models import init_chat_model
from langchain_core.messages import HumanMessage, AIMessage
from langchain_core.messages.utils import trim_messages, count_tokens_approximately
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.graph import StateGraph, START, END, MessagesState
from langgraph.store.postgres.aio import AsyncPostgresStore
from langmem import create_memory_store_manager
from langchain.tools import tool
# Импортируем analyze_fen из локального модуля stockfish
from stockfish_dv.chess_engine import analyze_fen
from langchain_google_genai.embeddings import GoogleGenerativeAIEmbeddings
from pydantic import BaseModel, Field
from trustcall import create_extractor
load_dotenv()

# Глобальные переменные для хранения инициализированных компонентов
_graph = None
_checkpointer = None
_store = None
_llm = None
_manager = None
_initialized = False
_checkpointer_cm = None
_store_cm = None
_loop = None
_loop_thread = None


class State(MessagesState):
    fen: Optional[str] = None

class FenOutput(BaseModel):
    parsed_fen: Optional[str] = Field(None, description="Parsed current chess position in FEN format")


def extract_content_string(content):
    """
    Безопасно извлекает строку из content сообщения.
    Обрабатывает случаи, когда content - это строка, список или объект.
    """
    if isinstance(content, str):
        return content
    elif isinstance(content, list):
        # Если content - это список блоков, извлекаем текст из каждого блока
        text_parts = []
        for item in content:
            if isinstance(item, dict):
                # Может быть блок с типом и текстом
                if 'text' in item:
                    text_parts.append(str(item['text']))
                elif 'content' in item:
                    text_parts.append(str(item['content']))
            elif isinstance(item, str):
                text_parts.append(item)
            else:
                text_parts.append(str(item))
        return ' '.join(text_parts)
    elif isinstance(content, dict):
        # Если content - это словарь, пытаемся извлечь текст
        if 'text' in content:
            return str(content['text'])
        elif 'content' in content:
            return str(content['content'])
        else:
            return str(content)
    else:
        # В остальных случаях просто конвертируем в строку
        return str(content)


@tool("stockfish_analyze")
async def stockfish_analyze_tool(fen: str, time_limit: float = 0.5):
    """
    Analyze a chess position in FEN format using Stockfish engine.
    Returns best move, score, principal variation, and explanation.
    """
    result = await analyze_fen(fen, time_limit=time_limit)
    text = (
        f"Лучший ход: {result['best_move']}\n"
        f"Оценка: {result['score']}\n"
        f"Вариант: {' '.join(result['pv'])}\n"
        f"Комментарий: {result['explanation']}"
    )
    return text


async def extraction(state: State):
    """
    Извлекает FEN позицию из сообщения пользователя или использует текущую позицию с доски.
    """
    parser = create_extractor(_llm, tools=[FenOutput], tool_choice="any", enable_inserts=True)
    
    # Получаем текущую FEN позицию из state (если она была передана с фронтенда)
    current_fen = state.get("fen")
    
    prompt = f"""
    You are a professional assistant for extracting chess positions in FEN format.

    **Task:**
    Analyze the user's message and extract the chess position in FEN format if mentioned, or use the current board position.

    **Current board position (FEN):**
    {current_fen if current_fen else "Not provided"}

    **Instructions:**
    1. If the user mentions a specific chess position in FEN format in their message, extract it.
    2. If the user asks about the current position and a current FEN is provided above, use that FEN.
    3. If the user asks to analyze "this position" or "current position" and current_fen is provided, use current_fen.
    4. If no FEN is mentioned and no current_fen is provided, set parsed_fen to null.
    5. FEN format example: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    6. Return the result strictly as a Pydantic object with field "parsed_fen".

    **Examples:**
    - Input: "Проанализируй эту позицию" (with current_fen provided)
      Output: parsed_fen = current_fen value
    
    - Input: "Какая позиция на доске?" (with current_fen provided)
      Output: parsed_fen = current_fen value
    
    - Input: "Проанализируй позицию rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
      Output: parsed_fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    
    - Input: "Привет, как дела?" (no FEN mentioned, no current_fen)
      Output: parsed_fen = null
    """
    try:
        user_message_content = extract_content_string(state["messages"][-1].content)
        
        # Если есть текущая FEN позиция, добавляем её в контекст сообщения
        if current_fen:
            user_message_with_fen = f"Current board position: {current_fen}\n\nUser message: {user_message_content}"
        else:
            user_message_with_fen = user_message_content
    
        messages_for_parser = [
            {"role": "system", "content": prompt}, 
            {"role": "user", "content": user_message_with_fen} 
        ]
        res = await parser.ainvoke({"messages": messages_for_parser})

        parsed_fen = res["responses"][0].parsed_fen if res["responses"] else None
        
        # Если не удалось извлечь из сообщения, но есть текущая позиция, используем её
        if not parsed_fen and current_fen:
            parsed_fen = current_fen

        return {
            "fen": parsed_fen
        }
    
    except Exception as e:
        # В случае ошибки, если есть текущая FEN, используем её
        if current_fen:
            return {"fen": current_fen}
        return {"fen": None, "error": f"Failed to extract FEN: {e}"}


async def agent_chat(state: State, config: RunnableConfig):
    """Обработка сообщения агентом"""
    # short-term memory (trim_messages is used)
    messages = trim_messages(
        state["messages"],
        strategy="last",
        token_counter=count_tokens_approximately,
        max_tokens=256,
        include_system=True,
        allow_partial=False,
        start_on="human",
        end_on=("human", "tool")
    )
    
    # long-term memory
    query_text = extract_content_string(state["messages"][-1].content)
    memories = await _manager.asearch(
        query=query_text,
        config=config
    )

    # Получаем извлеченную FEN позицию из state
    extracted_fen = state.get("fen")
    
    fen_context = ""
    if extracted_fen:
        fen_context = f"\n\n**Current chess position (FEN):** {extracted_fen}\nUse this FEN when the user asks about the current position or wants to analyze it."
    
    agent = create_react_agent(
        _llm,
        tools=[stockfish_analyze_tool],
        prompt=f"""You are a professional chess assistant. Your primary goal is to provide clear, friendly, and instructive explanations about chess positions, chess openings.
        {fen_context}

        **Instructions:**
        1. **Analyze FEN:** Always use the `stockfish_analyze` tool when:
           - The user asks to analyze a position (use the FEN from context if available)
           - The user provides a chess position in FEN format
           - The user asks "what's the best move" or similar questions about the current position
        2. **Result Interpretation:** When you receive the output from the tool, **NEVER** show the raw internal Stockfish scores (like 'PovScore(Mate(+1), WHITE)' or raw Python object strings).
        3. **Friendly Response:** Use the information provided by the tool (Лучший ход, Оценка, Вариант, Комментарий) to formulate a detailed, helpful, and easy-to-understand response in Russian.
        4. **Context:** You have access to previous conversations/memories: {str(memories)}.
        5. **Tone:** Maintain a friendly and instructive tone. Explain *why* the move is good (e.g., "Этот ход приводит к мату в один ход" или "Это дает небольшое позиционное преимущество").
        """
    )
    response = await agent.ainvoke({"messages": messages}, config=config)

    # Сохраняем в память только если есть валидный контент
    try:
        user_content = extract_content_string(state["messages"][-1].content)
        ai_content = extract_content_string(response["messages"][-1].content)
        
        # Проверяем, что контент - это непустая строка
        if user_content.strip() and ai_content.strip():
            await _manager.ainvoke({
                "messages": [
                    HumanMessage(content=user_content),
                    AIMessage(content=ai_content)
                ]
            })
    except Exception as e:
        # Логируем ошибку, но не прерываем выполнение
        print(f"Warning: Failed to save to memory: {e}")

    return {"messages": [AIMessage(response["messages"][-1].content)]}


async def initialize_graph():
    """Инициализация графа и всех необходимых компонентов"""
    global _graph, _checkpointer, _store, _llm, _manager, _initialized, _checkpointer_cm, _store_cm
    
    if _initialized:
        return
    
    # Инициализация LLM
    _llm = init_chat_model(
        model=os.getenv("MODEL_LLM_NAME"),
        model_provider=os.getenv("MODEL_PROVIDER"),
        temperature=float(os.getenv("MODEL_LLM_TEMPERATURE"))
    )
    
    # Инициализация embeddings
    embeddings = GoogleGenerativeAIEmbeddings(
        model="text-embedding-004",
        google_api_key=os.getenv("GEMINI_API_KEY")
    )
    
    # Настройка store
    store_index = {
        "dims": 768,
        "embed": embeddings
    }
    
    pg_uri = os.getenv("PG_URI")
    
    # Создаем контекстные менеджеры и сохраняем их для предотвращения закрытия
    _checkpointer_cm = AsyncPostgresSaver.from_conn_string(pg_uri)
    _store_cm = AsyncPostgresStore.from_conn_string(pg_uri, index=store_index)
    
    # Входим в контекстные менеджеры и сохраняем объекты
    # Это держит соединения открытыми до тех пор, пока мы не вызовем __aexit__
    _checkpointer = await _checkpointer_cm.__aenter__()
    _store = await _store_cm.__aenter__()
    
    # Настраиваем соединения
    await asyncio.gather(_checkpointer.setup(), _store.setup())
    
    # Инициализация memory manager
    _manager = create_memory_store_manager(
        _llm,
        query_model=_llm,
        schemas=[],
        instructions=(),
        query_limit=int(os.getenv("STORE_QUERY_LIMIT")),
        namespace=("memories", "{thread_id}"),
        enable_deletes=False
    )
    
    # Создание графа
    graph_builder = StateGraph(State)
    graph_builder.add_node("extraction", extraction)
    graph_builder.add_node("agent", agent_chat)
    graph_builder.add_edge(START, "extraction")
    graph_builder.add_edge("extraction", "agent")
    graph_builder.add_edge("agent", END)
    
    _graph = graph_builder.compile(checkpointer=_checkpointer, store=_store)
    _initialized = True


async def process_message(user_message: str, thread_id: str, current_fen: Optional[str] = None) -> str:
    """
    Обработка сообщения пользователя
    
    Args:
        user_message: Сообщение пользователя
        thread_id: Уникальный идентификатор потока (сессии)
        current_fen: Текущая FEN позиция на доске (опционально)
    
    Returns:
        Ответ агента
    """
    global _graph, _initialized
    
    if not _initialized:
        await initialize_graph()
    
    config = {"configurable": {"thread_id": thread_id}}
    
    try:
        state = State(messages=[HumanMessage(user_message)], fen=current_fen)
        state = await _graph.ainvoke(state, config)
        # Безопасно извлекаем строку из content
        assistant_reply = extract_content_string(state["messages"][-1].content)
        return assistant_reply
    except Exception as e:
        error_str = str(e).lower()
        
        # Если соединение закрыто, переинициализируем граф
        if "connection is closed" in error_str or "closed" in error_str:
            _initialized = False
            await initialize_graph()
            # Повторяем попытку
            state = State(messages=[HumanMessage(user_message)], fen=current_fen)
            state = await _graph.ainvoke(state, config)
            assistant_reply = extract_content_string(state["messages"][-1].content)
            return assistant_reply
        # Если превышена квота API
        elif "quota" in error_str or "429" in error_str or "resourceexhausted" in error_str:
            return "Извините, превышен лимит запросов к API. Пожалуйста, попробуйте позже или проверьте настройки вашего API ключа."
        else:
            raise


def _get_or_create_loop():
    """Получает или создает глобальный event loop в отдельном потоке"""
    global _loop, _loop_thread
    
    if _loop is None or _loop.is_closed():
        import threading
        
        def run_loop(loop):
            asyncio.set_event_loop(loop)
            loop.run_forever()
        
        _loop = asyncio.new_event_loop()
        _loop_thread = threading.Thread(target=run_loop, args=(_loop,), daemon=True)
        _loop_thread.start()
    
    return _loop


def _run_in_loop(coro):
    """Выполняет корутину в глобальном event loop"""
    loop = _get_or_create_loop()
    future = asyncio.run_coroutine_threadsafe(coro, loop)
    return future.result()


def process_message_sync(user_message: str, thread_id: str, current_fen: Optional[str] = None) -> str:
    """
    Синхронная обертка для process_message (для использования в Flask)
    
    Args:
        user_message: Сообщение пользователя
        thread_id: Уникальный идентификатор потока (сессии)
        current_fen: Текущая FEN позиция на доске (опционально)
    
    Returns:
        Ответ агента
    """
    # Проверяем, инициализирован ли граф, и переинициализируем при необходимости
    if not _initialized:
        _run_in_loop(initialize_graph())
    
    return _run_in_loop(process_message(user_message, thread_id, current_fen))


async def cleanup():
    """Очистка ресурсов при завершении"""
    global _checkpointer, _store, _initialized, _checkpointer_cm, _store_cm
    
    if _initialized:
        # Выходим из контекстных менеджеров для закрытия соединений
        if _checkpointer_cm:
            await _checkpointer_cm.__aexit__(None, None, None)
        if _store_cm:
            await _store_cm.__aexit__(None, None, None)
        _initialized = False
        _checkpointer = None
        _store = None
        _checkpointer_cm = None
        _store_cm = None

