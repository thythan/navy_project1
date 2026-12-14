# project1 (Node.js + HTML + MySQL, CRUD)

```
project1/
├── docker-compose.yml
├── frontend/   (index.html, nginx.conf, Dockerfile)
├── backend/    (server.js, package.json, Dockerfile)
└── DB/         (init.sql, Dockerfile)
```

## Start
    docker compose up -d --build

## Stop
    docker compose down

Open: http://localhost:8080  (API: http://localhost:3000/api/students)

Student photos can be uploaded as JPEG, PNG, GIF, or WebP files up to 5 MB.
They are stored in the `uploads_data` Docker volume. Avoid `docker compose down -v`
if you want to keep uploaded photos and database data.
