FROM node:24.24.0-bookworm@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f

# The platform runs commands as the image's default user and writes uploads to WORKDIR as that user. It runs no
# ENTRYPOINT or CMD. The node user gives up uid 1000.
RUN userdel --remove node \
	&& useradd --uid 1000 --user-group --create-home --shell /bin/bash ubuntu \
	&& chmod 0700 /home/ubuntu \
	&& install -d -m 0755 /vercel \
	&& install -d -o ubuntu -g ubuntu -m 0700 /vercel/sandbox

COPY base.sh /opt/factory/base.sh

RUN bash /opt/factory/base.sh install \
	&& echo 'ubuntu ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/ubuntu \
	&& chmod 0440 /etc/sudoers.d/ubuntu \
	&& visudo -cf /etc/sudoers.d/ubuntu \
	&& rm -rf /tmp/* /root/.npm

RUN bash /opt/factory/base.sh verify

USER ubuntu
WORKDIR /vercel/sandbox
