data "aws_availability_zones" "available" { state = "available" }

locals {
  name = "pixelpushr-${var.environment}-${var.region}"
  azs  = slice(data.aws_availability_zones.available.names, 0, 2)
}

resource "aws_vpc" "main" {
  count                = local.legacy_enabled ? 1 : 0
  cidr_block           = var.vpc_cidr
  enable_dns_hostnames = true
  enable_dns_support   = true
  tags                 = { Name = local.name }
}

resource "aws_internet_gateway" "main" {
  count  = local.legacy_enabled ? 1 : 0
  vpc_id = aws_vpc.main[0].id
  tags   = { Name = "${local.name}-igw" }
}

resource "aws_subnet" "public" {
  count                   = local.legacy_enabled ? 2 : 0
  vpc_id                  = aws_vpc.main[0].id
  availability_zone       = local.azs[count.index]
  cidr_block              = cidrsubnet(var.vpc_cidr, 8, count.index)
  map_public_ip_on_launch = true
  tags                    = { Name = "${local.name}-public-${count.index + 1}" }
}

resource "aws_subnet" "private" {
  count             = local.legacy_enabled ? 2 : 0
  vpc_id            = aws_vpc.main[0].id
  availability_zone = local.azs[count.index]
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, count.index + 2)
  tags              = { Name = "${local.name}-private-${count.index + 1}" }
}

resource "aws_eip" "nat" {
  count  = local.legacy_enabled ? 1 : 0
  domain = "vpc"
}

resource "aws_nat_gateway" "main" {
  count         = local.legacy_enabled ? 1 : 0
  allocation_id = aws_eip.nat[0].id
  subnet_id     = aws_subnet.public[0].id
  depends_on    = [aws_internet_gateway.main]
  tags          = { Name = "${local.name}-nat" }
}

resource "aws_route_table" "public" {
  count  = local.legacy_enabled ? 1 : 0
  vpc_id = aws_vpc.main[0].id
}
resource "aws_route" "public" {
  count                  = local.legacy_enabled ? 1 : 0
  route_table_id         = aws_route_table.public[0].id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.main[0].id
}
resource "aws_route_table_association" "public" {
  count          = local.legacy_enabled ? 2 : 0
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public[0].id
}

resource "aws_route_table" "private" {
  count  = local.legacy_enabled ? 1 : 0
  vpc_id = aws_vpc.main[0].id
}
resource "aws_route" "private" {
  count                  = local.legacy_enabled ? 1 : 0
  route_table_id         = aws_route_table.private[0].id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.main[0].id
}
resource "aws_route_table_association" "private" {
  count          = local.legacy_enabled ? 2 : 0
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private[0].id
}

resource "aws_security_group" "lambda" {
  # Keep ENI cleanup permissions until the VPC security group is gone.
  depends_on = [aws_iam_role_policy_attachment.vpc, aws_iam_role_policy_attachment.import]
  timeouts {
    delete = "45m"
  }

  count       = local.legacy_enabled ? 1 : 0
  name        = "${local.name}-lambda"
  description = "Signage API and migration Lambda outbound traffic"
  vpc_id      = aws_vpc.main[0].id
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "database" {
  count       = local.legacy_enabled ? 1 : 0
  name        = "${local.name}-database"
  description = "PostgreSQL only from signage Lambda"
  vpc_id      = aws_vpc.main[0].id
  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.lambda[0].id]
  }
}

resource "aws_db_subnet_group" "main" {
  count      = local.legacy_enabled ? 1 : 0
  name       = "${local.name}-database"
  subnet_ids = aws_subnet.private[*].id
}

resource "aws_db_instance" "main" {
  count                       = local.legacy_enabled ? 1 : 0
  identifier                  = "${local.name}-postgres"
  engine                      = "postgres"
  instance_class              = "db.t4g.micro"
  allocated_storage           = 20
  max_allocated_storage       = 100
  storage_encrypted           = true
  db_name                     = "pixelpushr"
  username                    = "pixelpushr"
  manage_master_user_password = true
  db_subnet_group_name        = aws_db_subnet_group.main[0].name
  vpc_security_group_ids      = [aws_security_group.database[0].id]
  publicly_accessible         = false
  backup_retention_period     = 7
  deletion_protection         = var.environment == "production" && !var.allow_legacy_retirement
  skip_final_snapshot         = var.environment != "production" || var.allow_legacy_retirement
  final_snapshot_identifier   = var.environment == "production" ? "${local.name}-final" : null
  apply_immediately           = false
}
