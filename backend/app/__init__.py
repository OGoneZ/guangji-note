


def create_app(lifespan):
    # Keep media tools independent of web/database/local-model dependencies.
    from fastapi import FastAPI
    from .routers import provider, model, config, library, settings

    app = FastAPI(title="广记",lifespan=lifespan)
    app.include_router(provider.router, prefix="/api")
    app.include_router(model.router,prefix="/api")
    app.include_router(config.router,  prefix="/api")
    app.include_router(library.router, prefix="/api")
    app.include_router(settings.router, prefix="/api")

    return app
