FROM node:24-alpine AS tests
WORKDIR /app
COPY server.cjs transfer.cjs security.cjs projects.cjs project-test.cjs test.cjs ./
RUN node test.cjs
FROM node:24-alpine
WORKDIR /app
COPY --from=tests /app/server.cjs /app/transfer.cjs /app/security.cjs /app/projects.cjs ./
EXPOSE 18763
CMD ["node","/app/server.cjs"]
