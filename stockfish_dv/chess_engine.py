import sys
import os
from dotenv import load_dotenv
import chess
import chess.engine
import asyncio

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
            
            if cp >= 300:
                text_eval = "Значительное преимущество белых."
            elif cp >= 200:
                text_eval = "Уверенное преимущество белых."
            elif cp > 50:
                text_eval = "Небольшое преимущество белых."
            elif cp >= -50 and cp <= 50:
                text_eval = "Позиция примерно равная."
            elif cp > -200:
                text_eval = "Небольшое преимущество чёрных."
            elif cp >= -300:
                text_eval = "Уверенное преимущество чёрных."
            else: # cp < -300
                text_eval = "Значительное преимущество чёрных."
            # --- КОНЕЦ НОВОГО БЛОКА ---
                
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

# пример ручного теста
if __name__ == "__main__":
    #fen = chess.STARTING_FEN
    fen = "r1bqkbnr/pppp1ppp/8/3N4/3QP3/8/PPP2PPP/R1B1KB1R b KQkq - 0 6"
    result = asyncio.run(analyze_fen(fen))
    print(result)
