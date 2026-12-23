from typing import Any

import chromadb
from langchain_google_genai import GoogleGenerativeAIEmbeddings

from .config import GEMINI_API_KEY, GEMINI_EMBEDDING_MODEL, VECTOR_DIR


class ResumeVectorStore:
    def __init__(self) -> None:
        self.client = chromadb.PersistentClient(path=str(VECTOR_DIR))
        self.collection = self.client.get_or_create_collection(
            name="resume_context",
            metadata={"hnsw:space": "cosine"},
        )
        self._embeddings: GoogleGenerativeAIEmbeddings | None = None

    @property
    def available(self) -> bool:
        return bool(GEMINI_API_KEY)

    def _embedder(self) -> GoogleGenerativeAIEmbeddings:
        if not GEMINI_API_KEY:
            raise RuntimeError("GEMINI_API_KEY is required for resume embeddings.")
        if self._embeddings is None:
            self._embeddings = GoogleGenerativeAIEmbeddings(
                model=GEMINI_EMBEDDING_MODEL,
                google_api_key=GEMINI_API_KEY,
            )
        return self._embeddings

    def add_resume(
        self, resume_id: str, text: str, user_id: str = "default"
    ) -> None:
        chunks = [text[index : index + 1200] for index in range(0, len(text), 1000)]
        if not chunks:
            return
        vectors = self._embedder().embed_documents(chunks)
        ids = [f"{resume_id}-{index}" for index in range(len(chunks))]
        self.collection.delete(where=self._where(resume_id, user_id))
        self.collection.add(
            ids=ids,
            documents=chunks,
            embeddings=vectors,
            metadatas=[
                {"resume_id": resume_id, "user_id": user_id} for _ in chunks
            ],
        )

    @staticmethod
    def _where(resume_id: str, user_id: str) -> dict[str, Any]:
        return {
            "$and": [
                {"resume_id": resume_id},
                {"user_id": user_id},
            ]
        }

    def remove_resume(self, resume_id: str, user_id: str = "default") -> None:
        self.collection.delete(where=self._where(resume_id, user_id))

    def has_resume_embeddings(
        self, resume_id: str, user_id: str = "default"
    ) -> bool:
        result = self.collection.get(
            where=self._where(resume_id, user_id),
            limit=1,
        )
        return bool(result.get("ids"))

    def search(
        self,
        query: str,
        resume_id: str,
        user_id: str = "default",
        limit: int = 5,
    ) -> list[str]:
        if not self.available or not query.strip():
            return []
        result = self.collection.query(
            query_embeddings=[self._embedder().embed_query(query)],
            n_results=limit,
            where=self._where(resume_id, user_id),
            include=["documents"],
        )
        documents: list[list[str]] = result.get("documents") or []
        return documents[0] if documents else []

    def score_resumes(
        self,
        query: str,
        resume_texts: dict[str, str],
        user_id: str = "default",
    ) -> dict[str, float]:
        if not self.available or not query.strip() or not resume_texts:
            return {}
        query_vector = self._embedder().embed_query(query)
        ids = list(resume_texts)
        result: dict[str, float] = {}
        for resume_id in ids:
            matches = self.collection.query(
                query_embeddings=[query_vector],
                n_results=1,
                where=self._where(resume_id, user_id),
                include=["distances"],
            )
            distances: list[list[float]] = matches.get("distances") or []
            if distances and distances[0]:
                result[resume_id] = max(0.0, 1.0 - float(distances[0][0]))
        return result


vector_store = ResumeVectorStore()
