# stockfish/utils.py
import os
import chess
import chess.engine
import asyncio
from dotenv import load_dotenv

load_dotenv()

ENGINE_PATH = os.getenv("ENGINE_PATH")

async def analyze_fen(fen: str, time_limit: float = 0.5, depth: int | None = None):
    transport, engine = await chess.engine.popen_uci(ENGINE_PATH)
    board = chess.Board(fen)

    limit = chess.engine.Limit(time=time_limit)
    if depth:
        limit = chess.engine.Limit(depth=depth)
    
    info = await engine.analyse(board, limit, info=chess.engine.INFO_ALL)
    best_move = info.get("pv", [None])[0]
    score = info.get("score")
    pv = info.get("pv")

    if score:
        cp = score.white().score()
        mate = score.white().mate()
        if mate is not None:
            if mate > 0:
                text_eval = f"Мат в {mate} ход(а/ов) для белых."
            else:
                text_eval = f"Мат в {abs(mate)} ход(а/ов) для чёрных."
        elif cp is not None:
            if cp > 200:
                text_eval = "Преимущество белых."
            elif cp < -200:
                text_eval = "Преимущество чёрных."
            else:
                text_eval = "Позиция примерно равная."
        else:
            text_eval = "Нет оценки."
    else:
        text_eval = "Нет оценки."
    
    await engine.quit()

    return {
        "best_move": best_move.uci() if best_move else None,
        "pv": [m.uci() for m in pv] if pv else [],
        "score": str(score),
        "explanation": text_eval,
    }
