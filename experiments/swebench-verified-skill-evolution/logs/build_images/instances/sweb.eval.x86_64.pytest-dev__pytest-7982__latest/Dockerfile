FROM --platform=linux/x86_64 sweb.env.py.x86_64.1c4ab6d7bea9191d26d053:latest

COPY ./setup_repo.sh /root/
RUN sed -i -e 's/\r$//' /root/setup_repo.sh
RUN /bin/bash /root/setup_repo.sh

WORKDIR /testbed/
