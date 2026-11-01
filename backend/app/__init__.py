


def create_app(lifespan):
    # Keep media tools independent of web/database/local-model dependencies.
    from fastapi import FastAPI
    from .routers import note, provider, model, config, chat, library

    app = FastAPI(title="广记",lifespan=lifespan)
    app.include_router(note.router, prefix="/api")
    app.include_router(provider.router, prefix="/api")
    app.include_router(model.router,prefix="/api")
    app.include_router(config.router,  prefix="/api")
    app.include_router(chat.router, prefix="/api")
    app.include_router(library.router, prefix="/api")

    return app
