from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    groq_api_key: str = ""
    groq_model: str = "openai/gpt-oss-120b"
    groq_tts_model: str = "playai-tts"
    groq_tts_voice: str = "Arista-PlayAI"
    groq_stt_model: str = "whisper-large-v3"

    api_base_url: str = "http://localhost:8000"
    web_origin: str = "http://localhost:3000"
    asset_dir: str = "./assets"


settings = Settings()
