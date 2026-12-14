FROM mysql:8.0
ENV MYSQL_ROOT_PASSWORD=root123
ENV MYSQL_DATABASE=project1_db
COPY init.sql /docker-entrypoint-initdb.d/init.sql
EXPOSE 3306
