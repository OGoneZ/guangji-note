


def create_app(lifespan):
    # Keep media tools independent of web/database/local-model dependencies.
    from fastapi import FastAPI
    from .routers import library, settings

    app = FastAPI(title="广记",lifespan=lifespan)
    app.include_router(library.router, prefix="/api")
    app.include_router(settings.router, prefix="/api")

    return app
