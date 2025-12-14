import sys
import os
project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if project_root not in sys.path:
    sys.path.insert(0, project_root)
import asyncio
from dotenv import load_dotenv
from langgraph.prebuilt import create_react_agent
from langchain.chat_models import init_chat_model
from langchain.embeddings import init_embeddings
from langchain_core.messages import HumanMessage, AIMessage
from langchain_core.messages.utils import trim_messages, count_tokens_approximately
from langchain_core.runnables import RunnableConfig
from langfuse.langchain import CallbackHandler
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.graph import StateGraph, START, END, MessagesState
from langgraph.store.postgres.aio import AsyncPostgresStore
from langmem import create_memory_store_manager
from pydantic import BaseModel, Field
from typing import Optional
from trustcall import create_extractor
from langchain.tools import tool
from stockfish_dv.chess_engine import analyze_fen
PROJECT = os.getenv("PROJECT")
from langchain_google_genai.embeddings import GoogleGenerativeAIEmbeddings


load_dotenv()

llm = init_chat_model(
    model=os.getenv("MODEL_LLM_NAME"),
    model_provider=os.getenv("MODEL_PROVIDER"),
    temperature=float(os.getenv("MODEL_LLM_TEMPERATURE"))
)

"""embeddings = init_embeddings(
    model=os.getenv("MODEL_EMBED_NAME"),
    provider=os.getenv("MODEL_PROVIDER")
)"""
embeddings = GoogleGenerativeAIEmbeddings(
    model="text-embedding-004",
    google_api_key=os.getenv("GEMINI_API_KEY")
)

class State(MessagesState):
    fen: Optional[str]

class FenOutput(BaseModel):
    parsed_fen: Optional[str] = Field(None, description="Parsed current chess position in FEN format")

graph_builder = StateGraph(State)

store_index = {
        "dims": 768,
        "embed": embeddings
     }

manager = create_memory_store_manager(
    llm,
    query_model=llm,
    schemas=[],
    instructions=(),
    query_limit=int(os.getenv("STORE_QUERY_LIMIT")),
    namespace=("memories", "{thread_id}"),
    enable_deletes=False
)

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
    parser = create_extractor(llm, tools=[FenOutput], tool_choice="any", enable_inserts=True)
    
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
        user_message_content = state["messages"][-1].content
        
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
    memories = await manager.asearch(
    query=state["messages"][-1].content,
    config=config
    )

    agent = create_react_agent(
        llm,
        tools=[stockfish_analyze_tool],
        prompt=f"""You are a professional chess assistant. Your primary goal is to provide clear, friendly, and instructive explanations about chess positions.

        **Instructions:**
        1. **Analyze FEN:** Always use the `stockfish_analyze` tool when the user provides a chess position in FEN format and asks for an analysis.
        2. **Result Interpretation:** When you receive the output from the tool, **NEVER** show the raw internal Stockfish scores (like 'PovScore(Mate(+1), WHITE)' or raw Python object strings).
        3. **Friendly Response:** Use the information provided by the tool (Лучший ход, Оценка, Вариант, Комментарий) to formulate a detailed, helpful, and easy-to-understand response in Russian.
        4. **Context:** You have access to previous conversations/memories: {str(memories)}.
        5. **Tone:** Maintain a friendly and instructive tone. Explain *why* the move is good (e.g., "Этот ход приводит к мату в один ход" или "Это дает небольшое позиционное преимущество").
        """
    )
    response = await agent.ainvoke({"messages": messages},config=config,)

    await manager.ainvoke({"messages": [HumanMessage(state["messages"][-1].content), AIMessage(response["messages"][-1].content)]})

    return {"messages": [AIMessage(response["messages"][-1].content)]}

graph_builder.add_node("agent", agent_chat)
graph_builder.add_edge(START, "agent")
graph_builder.add_edge("agent", END)

async def main(state: State = {"messages": [], "context": {}}) -> None:
    async with (
        AsyncPostgresSaver.from_conn_string(os.getenv("PG_URI")) as checkpointer,
        AsyncPostgresStore.from_conn_string(os.getenv("PG_URI"), index=store_index) as store
    ):
        await asyncio.gather(checkpointer.setup(), store.setup())
        graph = graph_builder.compile(checkpointer=checkpointer, store=store)

        config = {"configurable": {"thread_id": "2"}}

        print("Type 'exit', 'quit', or 'q' to stop.\n")

        loop = asyncio.get_event_loop()

        while True:
            user_input = await loop.run_in_executor(None, lambda: input("Message: "))
            if user_input.lower() in {"exit", "quit", "q"}:
                print("Bye")
                break 

            state["messages"].append(HumanMessage(user_input))
            state = await graph.ainvoke(state, config)

            assistant_reply = state["messages"][-1].content
            print(f"Assistant: {assistant_reply}\n")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except (KeyboardInterrupt, asyncio.CancelledError):
        print("Bye")


        
